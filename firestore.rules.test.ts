/**
 * Phase 0 Security Test Specification for BomProjeto Firestore Rules.
 * Verifies that all "Dirty Dozen" adversarial payloads are rejected with PERMISSION_DENIED.
 *
 * Run against Firebase Emulator with @firebase/rules-unit-testing when emulator is active.
 */

export interface SecurityTestCase {
  id: number;
  name: string;
  operation: 'create' | 'update' | 'get' | 'list' | 'delete';
  path: string;
  auth: { uid: string; email: string; email_verified: boolean } | null;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED' | 'ALLOW';
}

export const DIRTY_DOZEN_SECURITY_CASES: SecurityTestCase[] = [
  {
    id: 1,
    name: 'Shadow Field Injection on User Create',
    operation: 'create',
    path: 'users/attacker-1',
    auth: { uid: 'attacker-1', email: 'attacker@example.com', email_verified: true },
    payload: {
      uid: 'attacker-1',
      name: 'Attacker',
      email: 'attacker@example.com',
      role: 'media_buyer',
      plan: 'free',
      onboardingStatus: 'active',
      isSuperadmin: true,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Self-Assigned Admin Role Escalation',
    operation: 'create',
    path: 'users/attacker-1',
    auth: { uid: 'attacker-1', email: 'attacker@example.com', email_verified: true },
    payload: {
      uid: 'attacker-1',
      name: 'Attacker',
      email: 'attacker@example.com',
      role: 'admin',
      plan: 'escala',
      onboardingStatus: 'active',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Unverified Email Spoofing Admin Access',
    operation: 'list',
    path: 'projects',
    auth: { uid: 'spoof-1', email: 'henrique.ferrazms@gmail.com', email_verified: false },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Cross-Tenant OwnerId Spoofing on Project Create',
    operation: 'create',
    path: 'projects/proj-spoof',
    auth: { uid: 'user-b', email: 'b@example.com', email_verified: true },
    payload: {
      id: 'proj-spoof',
      ownerId: 'user-a',
      ownerEmail: 'a@example.com',
      code: '#OS-999',
      clientName: 'Victim Client',
      title: 'Hijacked Project',
      status: 'em_andamento',
      progressPercent: 0,
      totalValue: 5000,
      isDeleted: false,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'ID Poisoning (>128 chars)',
    operation: 'create',
    path: `projects/${'x'.repeat(200)}`,
    auth: { uid: 'user-a', email: 'a@example.com', email_verified: true },
    payload: {
      id: 'x'.repeat(200),
      ownerId: 'user-a',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'PII Cross-User Profile Read',
    operation: 'get',
    path: 'users/user-a',
    auth: { uid: 'user-b', email: 'b@example.com', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Blanket Users Collection List by Non-Admin',
    operation: 'list',
    path: 'users',
    auth: { uid: 'user-b', email: 'b@example.com', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Orphaned Subcollection Stage Write',
    operation: 'create',
    path: 'projects/missing-project/stages/stage-1',
    auth: { uid: 'user-b', email: 'b@example.com', email_verified: true },
    payload: {
      id: 'stage-1',
      projectId: 'missing-project',
      name: 'Briefing',
      status: 'current',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Immutable OwnerId Tampering on Update',
    operation: 'update',
    path: 'projects/proj-1',
    auth: { uid: 'user-a', email: 'a@example.com', email_verified: true },
    payload: {
      ownerId: 'user-b',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Terminal State Modification on Completed Project',
    operation: 'update',
    path: 'projects/proj-completed',
    auth: { uid: 'user-a', email: 'a@example.com', email_verified: true },
    payload: {
      totalValue: 1,
      status: 'em_andamento',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Backdated Client Timestamp Forgery',
    operation: 'create',
    path: 'workspaces/ws-1',
    auth: { uid: 'user-a', email: 'a@example.com', email_verified: true },
    payload: {
      id: 'ws-1',
      ownerId: 'user-a',
      createdAt: '2020-01-01T00:00:00Z',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Ghost Field & Value Poisoning on Update',
    operation: 'update',
    path: 'projects/proj-1',
    auth: { uid: 'user-a', email: 'a@example.com', email_verified: true },
    payload: {
      ghostField: 'injected',
    },
    expected: 'PERMISSION_DENIED',
  },
];
