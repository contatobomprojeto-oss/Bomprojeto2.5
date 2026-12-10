# Security Specification — BomProjeto Firestore (Phase 0 TDD)

## 1. Data Invariants
1. **Strict Tenant & Owner Isolation:** Every `Project`, `Workspace`, `Tenant`, and `SupportAlert` document MUST carry a valid `ownerId` matching `request.auth.uid` on creation, and `ownerId` is strictly immutable on update.
2. **PII Protection (`/users/{userId}`):** User documents containing `email`, `phone`, and `pixKey` can only be read (`get`) by the owning user (`request.auth.uid == userId`) or a verified platform Superadmin. Non-admin users cannot list `/users`.
3. **No Self-Assigned Privileges:** Regular users cannot assign `role: "admin"`, `teamRole: "admin"`, or write to `/admins/{userId}`. Only the verified founder email (`henrique.ferrazms@gmail.com` with `email_verified == true`) or existing admin records hold superadmin status.
4. **Master Gate for Subcollections:** Access to `/projects/{projectId}/stages/{stageId}`, `/projects/{projectId}/updates/{updateId}`, and `/tenants/{tenantId}/memberships/{memberId}` is strictly gated by `get()` / `exists()` verification on the parent document's `ownerId`.
5. **Terminal State Locking:** Once a `Project` reaches `status == 'concluido'` (non-admin), status transitions and financial tampering are blocked unless overridden by Superadmin.
6. **Temporal & ID Integrity:** All IDs match `^[a-zA-Z0-9_\\-]+$` (max 128 chars), string fields enforce `.size()` bounds, arrays enforce `.size() <= MAX`, and `createdAt` / `updatedAt` match `request.time`.

## 2. The "Dirty Dozen" Attack Payloads
1. **Shadow Field Injection on User Create:** `{ "uid": "u1", "name": "Eve", "email": "eve@test.com", "role": "media_buyer", "plan": "free", "onboardingStatus": "active", "isSuperadmin": true, "createdAt": "<time>", "updatedAt": "<time>" }` -> Rejected by `keys().hasOnly(...)`.
2. **Privilege Escalation on User Create:** `{ "uid": "u1", "name": "Eve", "email": "eve@test.com", "role": "admin", "plan": "escala", ... }` -> Rejected because non-owner cannot set `role: "admin"` or `plan != "free"`.
3. **Email Spoofing Attack:** Authenticated token with `email: "henrique.ferrazms@gmail.com"` and `email_verified: false` attempting admin list on `/projects` -> Rejected by `email_verified == true` check.
4. **Cross-Tenant Project Spoofing:** User `u2` creating `/projects/p1` with `ownerId: "u1"` -> Rejected by `incoming().ownerId == request.auth.uid`.
5. **1MB ID Poisoning:** Document ID of 1,500 chars on `/projects/{projectId}` -> Rejected by `isValidId(projectId)`.
6. **PII Cross-User Read:** User `u2` calling `get(/users/u1)` -> Rejected by `isOwner(userId) || isAdmin()`.
7. **Blanket Collection Scraping:** Non-admin calling `list(/projects)` without `where('ownerId', '==', uid)` -> Rejected by `resource.data.ownerId == request.auth.uid`.
8. **Orphaned Subcollection Stage Write:** Creating `/projects/nonexistent/stages/s1` -> Rejected by Master Gate `exists(/projects/nonexistent)` & parent `ownerId` match.
9. **Owner Transfer on Update:** Updating `/projects/p1` changing `ownerId` from `u1` to `u2` -> Rejected by `incoming().ownerId == existing().ownerId`.
10. **Terminal Project Mutation:** Non-admin updating `totalValue` on a `status == 'concluido'` project -> Rejected by Terminal State Locking.
11. **Backdated Timestamp Tampering:** Creating a project with client-supplied `createdAt: "2020-01-01T00:00:00Z"` instead of server `request.time` -> Rejected by `incoming().createdAt == request.time`.
12. **Unbounded Array / Ghost Field Update:** Updating `/projects/p1` with `{ "updates": [/* > 50 items */], "secretFlag": true }` -> Rejected by `affectedKeys().hasOnly(...)` and `updates.size() <= 50`.
