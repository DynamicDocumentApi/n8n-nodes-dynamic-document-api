/**
 * E-Invoice: a validated e-invoice XML (XRechnung, EN 16931, Factur-X / ZUGFeRD) from invoice data (POST /v1/einvoices),
 * and the check of a received one, which also reads what the invoice states (POST /v1/einvoices/validate).
 */
import type { IDataObject, IExecuteFunctions, INodeExecutionData, INodeProperties, JsonObject } from 'n8n-workflow';
import { NodeApiError, NodeOperationError, jsonParse } from 'n8n-workflow';

import { DEFAULT_MAX_WAIT_SECONDS } from '../../shared/constants';
import { createRender, envelope, idempotencyKey, waitForRender } from '../../shared/render';
import { apiRequest, isAnsweredProblem, type AnsweredProblem } from '../../shared/transport';
import type { Render } from '../../shared/types';
import { outputFields, renderOptions, show, uploadBinary } from './common';

const R = 'eInvoice';

export const eInvoiceDescription: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: [R] } },
		default: 'create',
		options: [
			{
				name: 'Create',
				value: 'create',
				description: 'Create a validated e-invoice XML from invoice data',
				action: 'Create an XML invoice',
			},
			{
				name: 'Validate',
				value: 'validate',
				description:
					'Check a received e-invoice (ZUGFeRD / Factur-X PDF, XRechnung or EN 16931 XML) and read what it states',
				action: 'Validate a received invoice',
			},
		],
	},

	// Validate
	{
		displayName: 'E-Invoice From',
		name: 'sourceType',
		type: 'options',
		default: 'binary',
		options: [
			{ name: 'Binary Field', value: 'binary', description: 'A PDF or XML from an earlier node, e.g. a mail attachment' },
			{ name: 'URL', value: 'url', description: 'A public https URL of a PDF or XML' },
			{ name: 'Render', value: 'render', description: 'An earlier render of this workspace, e.g. an e-invoice XML' },
		],
		displayOptions: show(R, ['validate']),
	},
	{
		displayName: 'Input Binary Field',
		name: 'sourceBinaryProperty',
		type: 'string',
		default: 'data',
		hint: 'The name of the input binary field containing the PDF or XML',
		displayOptions: { show: { resource: [R], operation: ['validate'], sourceType: ['binary'] } },
	},
	{
		displayName: 'File URL',
		name: 'sourceUrl',
		type: 'string',
		default: '',
		placeholder: 'https://example.com/invoice.pdf',
		displayOptions: { show: { resource: [R], operation: ['validate'], sourceType: ['url'] } },
	},
	{
		displayName: 'Render ID',
		name: 'sourceRenderId',
		type: 'string',
		default: '',
		placeholder: 'rnd_01J9ZM…',
		displayOptions: { show: { resource: [R], operation: ['validate'], sourceType: ['render'] } },
	},
	{
		displayName: 'Options',
		name: 'validateOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: show(R, ['validate']),
		options: [
			{
				displayName: 'Fail If Not an E-Invoice',
				name: 'failIfNoEInvoice',
				type: 'boolean',
				default: false,
				description:
					'Whether a file without an e-invoice the check covers fails the item. Off: it comes out with valid false and a reason, because most PDFs in an inbox are not e-invoices yet.',
			},
			{
				displayName: 'Max Wait (Seconds)',
				name: 'maxWaitSeconds',
				type: 'number',
				typeOptions: { minValue: 0, maxValue: 600 },
				default: DEFAULT_MAX_WAIT_SECONDS,
				description: 'How long to wait for a check that takes longer than the API answers synchronously',
			},
			{
				displayName: 'Reference',
				name: 'reference',
				type: 'string',
				default: '',
				description: 'Your own ID for the check, e.g. the mail ID, shown on the render',
			},
		],
	},
	{
		displayName: 'Profile',
		name: 'profile',
		type: 'options',
		default: 'XRECHNUNG',
		options: [
			{ name: 'EN 16931', value: 'EN16931' },
			{ name: 'Factur-X / ZUGFeRD BASIC', value: 'BASIC' },
			{ name: 'Factur-X / ZUGFeRD BASIC WL', value: 'BASIC_WL' },
			{ name: 'Factur-X / ZUGFeRD EXTENDED', value: 'EXTENDED' },
			{ name: 'Factur-X / ZUGFeRD MINIMUM', value: 'MINIMUM' },
			{ name: 'XRechnung 3.0 (German Public Sector)', value: 'XRECHNUNG' },
		],
		displayOptions: show(R, ['create']),
	},
	{
		displayName: 'Syntax',
		name: 'syntax',
		type: 'options',
		default: 'cii',
		options: [
			{ name: 'UN/CEFACT CII', value: 'cii', description: 'Every profile' },
			{ name: 'UBL 2.1', value: 'ubl', description: 'EN 16931 and XRechnung only' },
		],
		displayOptions: show(R, ['create']),
	},
	{
		displayName: 'Invoice (JSON)',
		name: 'invoice',
		type: 'json',
		default: '{}',
		required: true,
		description: 'The invoice as EN 16931 fields: number, issue_date, currency, seller, buyer, lines … See https://dynamicdocumentapi.com/docs/e-invoicing',
		displayOptions: show(R, ['create']),
	},
	...outputFields(show(R, ['create'])),
	renderOptions(show(R, ['create'])),
];

/** The codes of a file that holds no e-invoice the check covers: an answer, not a failure. */
const NO_EINVOICE = ['einvoice_not_found', 'einvoice_unsupported'] as const;

type Finding = { rule?: string; message?: string; count?: number };

function findings(conformance: unknown, list: 'errors' | 'warnings'): string[] {
	if (!conformance || typeof conformance !== 'object') return [];
	const out: string[] = [];
	for (const [report, label] of [
		['einvoice', 'E-invoice'],
		['pdfa', 'PDF/A'],
	] as const) {
		const entries = ((conformance as Record<string, Record<string, Finding[]> | undefined>)[report]?.[list] ?? []) as Finding[];
		for (const entry of entries) out.push(`${label} ${entry.rule ?? ''}: ${entry.message ?? ''}`.replace(' :', ':'));
	}
	return out;
}

/**
 * One item per check: the verdict, what the invoice states and the validators' findings as readable lines, with the
 * input item's binary data passed on (so the file can be filed or forwarded in the next step).
 */
function validationItem(render: Render, input: INodeExecutionData | undefined, itemIndex: number): INodeExecutionData {
	const result = (render.result ?? {}) as IDataObject;
	const running = render.status === 'queued' || render.status === 'processing';
	const json: IDataObject = {
		valid: typeof result.valid === 'boolean' ? result.valid : null,
		reason: null,
		invoice: (result.invoice as IDataObject | null | undefined) ?? null,
		vat_breakdown: (result.vat_breakdown as IDataObject[] | null | undefined) ?? null,
		totals: (result.totals as IDataObject | null | undefined) ?? null,
		document: (result.document as IDataObject | undefined) ?? null,
		errors: findings(result.conformance, 'errors'),
		warnings: findings(result.conformance, 'warnings'),
		render_id: render.id,
		status: render.status,
		test: render.test,
		billed_renders: render.billed_renders ?? null,
		reference: render.reference ?? null,
		conformance: (result.conformance as IDataObject | undefined) ?? null,
	};
	if (typeof result.invoice_lines_omitted === 'number') json.invoice_lines_omitted = result.invoice_lines_omitted;
	if (running) json.hint = 'Still running. Use Render → Wait with the render ID, then read its result.';
	return { json, binary: input?.binary, pairedItem: { item: itemIndex } };
}

/** The answer for a file without an e-invoice the check covers: `valid: false` and the API's message as `reason`. */
function noEInvoiceItem(
	answered: AnsweredProblem,
	test: boolean | null,
	input: INodeExecutionData | undefined,
	itemIndex: number,
): INodeExecutionData {
	const { problem } = answered;
	const json: IDataObject = {
		valid: false,
		reason: { code: problem.code ?? null, message: problem.render_error?.message ?? problem.detail ?? problem.title ?? null },
		invoice: null,
		vat_breakdown: null,
		totals: null,
		document: null,
		errors: [],
		warnings: [],
		render_id: problem.render_id ?? null,
		status: 'failed',
		test,
		billed_renders: 0,
		reference: null,
		conformance: null,
	};
	return { json, binary: input?.binary, pairedItem: { item: itemIndex } };
}

async function validateEInvoice(this: IExecuteFunctions, itemIndex: number): Promise<INodeExecutionData[]> {
	const options = this.getNodeParameter('validateOptions', itemIndex, {}) as IDataObject;
	const type = this.getNodeParameter('sourceType', itemIndex) as string;
	let source: IDataObject;
	if (type === 'url') source = { url: (this.getNodeParameter('sourceUrl', itemIndex) as string).trim() };
	else if (type === 'render') source = { render_id: (this.getNodeParameter('sourceRenderId', itemIndex) as string).trim() };
	else source = { upload_id: await uploadBinary.call(this, this.getNodeParameter('sourceBinaryProperty', itemIndex) as string, itemIndex) };
	const body: IDataObject = { source };
	const reference = typeof options.reference === 'string' ? options.reference.trim() : '';
	if (reference) body.reference = reference;

	const failIfNoEInvoice = options.failIfNoEInvoice === true;
	const answer = (await apiRequest.call(this, 'POST', '/einvoices/validate', {
		body,
		idempotencyKey: idempotencyKey(this, itemIndex, body),
		itemIndex,
		answerProblems: failIfNoEInvoice ? [] : NO_EINVOICE,
	})) as Render | AnsweredProblem;
	const input = this.getInputData()[itemIndex];
	if (isAnsweredProblem(answer)) return [noEInvoiceItem(answer, null, input, itemIndex)];
	const maxWait = typeof options.maxWaitSeconds === 'number' ? options.maxWaitSeconds : DEFAULT_MAX_WAIT_SECONDS;
	const render = await waitForRender.call(this, answer, maxWait, itemIndex);
	if (render.status === 'failed') {
		const code = render.error?.code;
		if (!failIfNoEInvoice && code && (NO_EINVOICE as readonly string[]).includes(code)) {
			const problem = { code, render_error: render.error ?? undefined, render_id: render.id };
			return [noEInvoiceItem({ problem, statusCode: 422 }, render.test, input, itemIndex)];
		}
		const reason = render.error ? `${render.error.code}: ${render.error.message}` : 'no error details';
		throw new NodeApiError(this.getNode(), (render.error ?? {}) as JsonObject, {
			message: `E-invoice check ${render.id} failed (${reason}).`,
			itemIndex,
		});
	}
	return [validationItem(render, input, itemIndex)];
}

export async function executeEInvoice(
	this: IExecuteFunctions,
	operation: string,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	if (operation === 'validate') return validateEInvoice.call(this, itemIndex);
	if (operation !== 'create') {
		throw new NodeOperationError(this.getNode(), `Unknown operation "${operation}"`, { itemIndex });
	}
	const raw = this.getNodeParameter('invoice', itemIndex) as string | IDataObject;
	const invoice = typeof raw === 'string' ? jsonParse<IDataObject>(raw, { errorMessage: 'Invoice (JSON) is not valid JSON' }) : raw;
	const body: IDataObject = {
		...envelope(this.getNodeParameter('options', itemIndex, {}) as IDataObject),
		profile: this.getNodeParameter('profile', itemIndex) as string,
		syntax: this.getNodeParameter('syntax', itemIndex, 'cii') as string,
		invoice,
	};
	return [await createRender.call(this, '/einvoices', body, itemIndex)];
}
