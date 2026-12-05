# Account setup: frontend guide

## Inheritance and contract sources

This feature guide extends the [general frontend implementation guide](../../shared/guides/frontend/frontend-implementation-guide.md). Follow its shared UI, TypeScript, API-client, and error-handling rules.

Use the [scoped account setup OpenAPI view](../../../api/v1/iam-account-setup.openapi.yaml) for this feature. It contains only the relevant operations and points to the canonical definitions in [the full IAM contract](../../../api/v1/iam.yaml). Use the canonical contract for authentication, user profile edits, shared schemas, and anything outside this flow. The [Core HTTP baseline](../../../api/baseline.yaml) defines the response envelope and Problem Details format.

## Feature boundary

The flow has two frontend surfaces:

1. An admin creates a user and can resend an unredeemed setup email.
2. The invited user follows the email link and chooses an initial password.

The account is `ACTIVE` immediately after creation and has `must_change_password: true` until setup completes. The API does not return the setup token or an initial password. Email ownership is established by redeeming the one-time token; there is no separate `email_verified` field or pending account status.

## Implemented API flow

| Step | Operation | Frontend behavior |
| --- | --- | --- |
| Create | `POST /api/v1/users` | Admin bearer token with `user:manage`; send `username`, `email`, `role`, and optional `display_name`. On `201`, use `data.id` and show that setup email is queued. |
| Set password | `POST /api/v1/auth/account-setup` | Public request from the setup page. Submit the `token` query value and `new_password` (12–256 characters). On `200` with `data.changed: true`, show completion and direct the user to the existing sign-in flow; this response does not create a session. |
| Resend | `POST /api/v1/users/{user_id}/setup-email/resend` | Admin bearer token with `user:manage`; no request body. On `202`, tell the admin the email was queued, not necessarily delivered. The response includes `data.expires_at`. |

The backend appends the one-time token as the `token` query parameter to the configured setup URL. Read it from the link when the setup page loads, then submit it to the public setup operation. Treat the token and password as secrets: do not log them or include them in analytics.

Keep the token in memory while the form is open, and remove it from the visible URL after reading it. The token is single-use and expires after 24 hours by default. The API contract defines password length; do not invent additional password requirements in the client.

Resend is available only while the account is active and still requires its initial password. Resending rotates the token, so an earlier link stops working. If the admin corrects the email first, the existing `PATCH /api/v1/users/{user_id}` operation revokes the pending token; then resend the setup email. See the full IAM contract for that profile update operation.

## Responses and user feedback

- Success responses use `{ data, meta }`; read feature values from `data`.
- Errors use the shared Problem Details contract. Handle the status for the current operation rather than assuming every failure is a form-validation error.
- Setup returns `400` for invalid or expired tokens, `409` for a concurrent account change, and `429` when the source-IP limit is reached. Respect `Retry-After` when present.
- Create and resend can return `503` when email delivery is not configured. Resend can return `404` when the account is no longer eligible.
- A `201` create response and `202` resend response mean the email was queued. Do not present either as proof of inbox delivery.
