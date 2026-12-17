# IAM module

IAM owns human identity and coarse-grained access capabilities for Dashboard,
AR, and Mobile clients. Its fixed role and permission catalog is provisional
and must be reviewed when a business capability is added. The initial catalog
contains 19 explicit permissions and no Agent Management permission.

## Role and permission rules

The system-defined roles are `IT_ADMIN`, `OPERATOR`, and `TECHNICIAN`. Each has
a fixed baseline in SPEC-002 §6. Effective permissions are the union of the
role baseline and the user's additional permissions. Additional permissions
must be catalog entries, unique, and absent from the role baseline. `user:manage`
and `user:grant` cannot be added to non-admin users. Wildcards and dynamic
permission codes are unsupported.

Changing a user's role clears all additional permissions. Account status is
independent of permission membership; an `INACTIVE` user cannot authorize.
Domain transitions protect the last active IT Admin. Persistence mutations
must enforce that invariant atomically with optimistic concurrency control;
the domain count supplied to a transition is a precondition, not a concurrency
guarantee by itself.

## Integration boundary

Consuming modules use `HumanAccessPort` and `HumanPrincipal` from the IAM
module's public exports. They do not import IAM domain or persistence internals.
IAM permissions are coarse capability checks only. The module that owns a
resource remains responsible for assignment, ownership, workflow state, and
record-level rules.

## HTTP authorization boundary

IAM registers the human authentication guard before the permission guard. Every
non-public HTTP route must declare `@AuthenticatedOnly()` or
`@RequirePermissions(...)`; missing or invalid policy is denied. Permission
policies use all-of semantics against the principal's current server-resolved
effective permissions. JWT permission claims are not used.

Health and authentication entry routes use the platform's `@PublicRoute()`
metadata. Browser refresh and logout remain public only at the bearer access
token layer; the browser handlers still enforce their cookie, CSRF and Origin
checks. Consuming modules import IAM's public authorization decorators and
`HumanAccessPort` from `@modules/iam`; IAM persistence, domain and session
internals remain private.

## User presence

Effective user presence is separate from account status. IAM stores a shared
`AUTOMATIC | BUSY | AWAY` preference and derives `ONLINE | BUSY | AWAY |
OFFLINE` from it and live device-session leases. An inactive account or a user
with no live lease is `OFFLINE`; otherwise `AUTOMATIC` becomes `ONLINE`.
Presence is only a coarse signal and grants no access or assignment guarantee.

The configurable initial heartbeat interval is 30 seconds and the session
lease lifetime is 90 seconds. The lease lifetime must exceed the heartbeat
interval. Each authenticated session renews only its own lease using server
time. Preferences apply across sessions and default to `AUTOMATIC`. Presence
state changes and heartbeat traffic do not emit Audit facts.

Consuming modules request presence only for their already-selected candidate
user IDs through `UserPresencePort`. Ticket and Maintenance own assignment,
eligibility, workload, fairness, and resource-specific policy; IAM does not
enumerate the user directory or make assignment decisions.

## Provisioning and bootstrap

There is no public sign-up route. An IT Admin creates an account through the
admin-protected `POST /api/v1/users` contract. IAM stores an unusable random
credential hash and, in the same Mongo transaction, stores the setup-token
hash and encrypted delivery copy alongside the audit and outbox facts. The
administrator response never contains the token or a password. The IAM email
consumer sends the link asynchronously; the user submits the token and a new
password to `POST /api/v1/auth/account-setup`. A successful redemption
consumes the token once, clears `mustChangePassword`, and audits the credential
change in the same transaction. An administrator can rotate and resend a
pending token with `POST /api/v1/users/{user_id}/setup-email/resend` while the
account is active and still requires initial setup.
If an administrator changes the email while initial setup is pending, IAM
revokes the old token in that profile-update transaction; the administrator
must then resend setup email to the corrected address.

Frontend implementation references: [account setup guide](../../../docs/local/engineering/account-setup-frontend-guide.md)
and [scoped OpenAPI view](../../../api/v1/iam-account-setup.openapi.yaml).
The full IAM contract remains authoritative for shared authentication and user
profile operations used around this flow.

The token expires after 24 hours by default (`IAM_SETUP_TOKEN_TTL_SECONDS`),
and MongoDB removes the token record after expiry. The encrypted delivery copy
is cleared after successful delivery or immediately when an admin resends or
changes the email during initial setup.
Configure `MAIL_DRIVER=smtp` for local SMTP such as Ethereal, or
`MAIL_DRIVER=resend` with a verified production sender. `MAIL_DRIVER=disabled`
is the default; account creation and setup-email resend return `503` until a
provider, sender, setup URL, and dedicated 32-byte
`IAM_SETUP_TOKEN_ENCRYPTION_KEY` are configured. Keep the encryption key in
deployment secrets and separate from JWT signing keys. Password recovery
email is outside this setup flow.

Email configuration:

| Variable                                               | Purpose                                                                        |
| ------------------------------------------------------ | ------------------------------------------------------------------------------ |
| `MAIL_DRIVER`                                          | `disabled`, `smtp`, or `resend`; defaults to `disabled`.                       |
| `MAIL_FROM`                                            | Verified sender address (required when delivery is enabled).                   |
| `MAIL_SMTP_HOST`, `MAIL_SMTP_PORT`, `MAIL_SMTP_SECURE` | Generic SMTP connection.                                                       |
| `MAIL_SMTP_USER`, `MAIL_SMTP_PASSWORD`                 | Optional paired SMTP credentials.                                              |
| `MAIL_API_KEY`                                         | Resend API key; required by the Resend driver.                                 |
| `MAIL_TIMEOUT_MS`                                      | Provider request timeout; defaults to 10 seconds.                              |
| `IAM_ACCOUNT_SETUP_URL`                                | Frontend page that accepts the `token` query parameter.                        |
| `IAM_SETUP_TOKEN_ENCRYPTION_KEY`                       | Separate 32-byte AES-256-GCM key encoded as 64 hex characters.                 |
| `IAM_SETUP_TOKEN_TTL_SECONDS`                          | Token lifetime; defaults to 86,400 seconds and is bounded to 5 minutes–7 days. |
| `IAM_ACCOUNT_SETUP_RATE_LIMIT_PER_MINUTE`              | Setup redemption requests per source IP; defaults to 10.                       |

Create the first IT Admin with `pnpm iam:seed-admin`, which starts the Nest
application context without opening an HTTP listener. Supply
`IAM_BOOTSTRAP_USERNAME`, `IAM_BOOTSTRAP_EMAIL`, and
`IAM_BOOTSTRAP_PASSWORD` to the seed process; `IAM_BOOTSTRAP_USER_ID` is
optional. Inject the initial password from the deployment secret manager only
for the seed job. The command never prints credentials, and repeated runs
return without changing an existing IT Admin. Deliver the configured initial
credential to the administrator through an approved secure channel; IAM
requires a password change at first login. Do not commit the password to an
environment file or source control.

## Database migrations

Build the application, then run `pnpm db:migrate:mongo` against the target
`MONGODB_URI` before deploying code that depends on the migration. The IAM
index migrations create indexes for user and session lookups, setup-token
lookups/expiry, uniqueness, and session expiry. Setup-token validity is
checked by the application; MongoDB TTL cleanup runs after expiry.
The migration does not rewrite or delete existing IAM records. If duplicate
data prevents a unique index from being created, the migration fails; resolve
the conflicting records and rerun the command.

## Authentication and browser deployment

Native AR/Mobile/WebView clients use `/api/v1/auth/login` and `/refresh` with
JSON access and refresh tokens; retain them in OS-protected secure storage.
The Dashboard uses `/api/v1/auth/browser/*`: the access token and CSRF proof
are returned in JSON, while the refresh token is an HttpOnly cookie. Browser
refresh and logout require both the current `X-CSRF-Token` and an exact
configured `Origin`. CORS allows credentials only for configured origins.
Prefer same-origin deployment behind a reverse proxy. Configured
cross-origin, same-site deployments use `SameSite=Lax`; cross-site cookie use
requires additional compatibility validation and explicit
`IAM_BROWSER_CROSS_SITE_COMPATIBILITY_VALIDATED=true` before selecting
`SameSite=None`.

Set `IAM_BROWSER_ALLOWED_ORIGINS` to a comma-separated list of exact HTTPS
origins (local HTTP origins are permitted for localhost development) and set
`IAM_BROWSER_CSRF_SECRET` to a private value of at least 32 characters. The
browser routes reject requests when an exact origin or CSRF secret is not
configured. Cookie `Domain` is omitted, and the Secure HttpOnly cookie is
scoped to `/api/v1/auth/browser`.

For local development, run `./generate-keys.ps1` from PowerShell to create an
RSA key pair and browser CSRF secret in the ignored `.env.local` file. Set
`IAM_BROWSER_ALLOWED_ORIGINS` there to the exact local Dashboard or Swagger UI
origin. Each run replaces the JWT key pair and CSRF secret. The temporary PEM
files are removed when the script exits. Production signing keys and CSRF
secrets must come from deployment secret management, not this local helper.

Authentication limits default to 5 login attempts per minute for each
source-IP/normalized-account pair and 30 refresh attempts per minute per
session. PoC counters are in process memory; a multi-instance deployment needs
shared rate-limit storage before treating the configured ceilings as global.
Access and refresh lifetimes default to 900 and 604800 seconds. JWT signing
uses configured RS256 keys, issuer, and audience. Credential-bearing responses
are `Cache-Control: no-store`; access and refresh credentials are never logged.

Account creation and password changes, as well as user-administration changes,
their per-user Audit resource sequence updates, and their Outbox facts share
one MongoDB transaction. Scalar-only changes use immutable `audit.fact` v1;
role and additional-permission set changes use v2, with complete before/after
permission arrays. Sequence allocation uses an atomic compare-and-increment
against the expected stored sequence. A stale or transient OCC conflict retries
the entire transaction up to three times, then returns a stable conflict.
MongoDB must support replica-set transactions. Profile, role, permission,
status, credential, and session-revocation changes omit secrets from audit.
