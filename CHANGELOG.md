# Changelog

## Unreleased

- **Fix:** rendering inside **Loop Over Items** no longer fails from the second pass on with "This Idempotency-Key was already used with a different request body." The key now also depends on the request, so every pass gets its own document and a retry of the same request still doesn't render twice.

## 0.1.4

- **Trigger:** the optional filter **Template Names or IDs** moved into **Options**. Workflows saved with the filter keep it; the node then shows how to change or remove it.

## 0.1.3

- Both nodes have search aliases, so n8n's node search finds them by what they do ("PDF", "HTML to PDF", "Merge PDF", "Invoice", "ZUGFeRD", "XRechnung" and more), not only by name. No other changes to the nodes.

## 0.1.2

- **E-Invoice → Validate** checks a received e-invoice (ZUGFeRD / Factur-X PDF, XRechnung or EN 16931 XML) from a binary field, a URL or an earlier render. It returns the verdict, the findings as readable lines and what the invoice states (invoice data, VAT breakdown and totals), and passes the input's binary data on. A file without an e-invoice gives `valid: false` with a `reason` instead of failing, unless **Fail If Not an E-Invoice** is on.
- The node is also listed under **Finance & Accounting**.

## 0.1.1

- Published from GitHub Actions through npm trusted publishing (OIDC) instead of a stored token. No changes to the nodes.

## 0.1.0

- First release: the **Dynamic Document API** node (documents, images, PDF tools, e-invoices, batches, renders, templates, signed links, account) and the **Dynamic Document API Trigger** for webhook events.
- Template data from each template's schema (**Map Each Field**) or as JSON, files as binary data, waiting for slow renders, and use as an AI Agent tool.
- The trigger checks every delivery's signature, never makes its endpoint the workspace's default, and skips renders made in n8n unless asked.
