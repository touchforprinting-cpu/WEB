# Security Specification — Marsa Maritime Intel

## Data Invariants
1. Only verified Owners (`kdoda151@gmail.com`, `touch.for.printing@gmail.com`, or delegated `owner` records in `/admins`) can modify `/appSettings/main` or grant/revoke `/admins/{adminId}` roles.
2. Every `/directoryEntries/{entryId}` document MUST bind `ownerUid == request.auth.uid` on creation, preserve `ownerUid` and `createdAt` immutably on update, and enforce `updatedAt == request.time`.
3. All reads/lists of `/admins` and `/directoryEntries` containing contact emails are strictly gated by `isOwner()`, `isAdmin()`, or `resource.data.ownerUid == request.auth.uid` (no blanket `isSignedIn()` reads).
4. Every document ID must match `^[a-zA-Z0-9_\-]+$` (max 128 chars) and all strings/lists must enforce explicit `.size()` limits.
5. All writes require `request.auth != null && request.auth.token.email_verified == true`.

## Dirty Dozen Adversarial Payloads Tested
1. Unauthenticated write to `/appSettings/main` -> PERMISSION_DENIED
2. Non-owner authenticated write to `/appSettings/main` -> PERMISSION_DENIED
3. Unverified email (`email_verified: false`) pretending to be `kdoda151@gmail.com` -> PERMISSION_DENIED
4. Privilege escalation: regular user creating `/admins/self_gmail_com` -> PERMISSION_DENIED
5. Shadow field injection (`extraAdmin: true`) on `/directoryEntries/{entryId}` -> PERMISSION_DENIED
6. Forged `ownerUid` on `/directoryEntries/{entryId}` create -> PERMISSION_DENIED
7. Reassigning `ownerUid` or `createdAt` on `/directoryEntries/{entryId}` update -> PERMISSION_DENIED
8. Client-spoofed `updatedAt` timestamp != `request.time` -> PERMISSION_DENIED
9. Oversized document ID (>128 chars or special characters) -> PERMISSION_DENIED
10. Unbounded `presetQueries` array (>12 items) in `/appSettings/main` -> PERMISSION_DENIED
11. Non-owner reading another user's `/directoryEntries` via `list` or `get` -> PERMISSION_DENIED
12. Deleting `/appSettings/main` even by an authenticated user -> PERMISSION_DENIED
