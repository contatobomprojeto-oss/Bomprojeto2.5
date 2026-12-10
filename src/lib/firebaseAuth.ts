import {
  User,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  serverTimestamp,
  collection,
  query,
  where,
  limit,
  getDocs,
} from 'firebase/firestore';
import {
  auth,
  db,
  googleProvider,
  OperationType,
  handleFirestoreError,
  clampStr,
  sanitizeFirestoreId,
  stripUndefined,
} from './firebaseClient';
import { UserProfile, SAAS_OWNER_EMAIL } from '../types';

export type FirebaseSession = {
  uid: string;
  email: string;
  emailVerified: boolean;
};

/**
 * Converte um usuário do Firebase Auth + documento do Firestore em UserProfile.
 * Mantém isolamento estrito: apenas SAAS_OWNER_EMAIL recebe privilégios de admin.
 */
export function mapFirebaseUserToProfile(
  fbUser: User,
  extraProfileData?: Partial<UserProfile> & { activeTenantId?: string; onboardingStatus?: string }
): UserProfile {
  const email = (fbUser.email || '').trim().toLowerCase();
  const isOwner = email === SAAS_OWNER_EMAIL.toLowerCase();

  const emailUsername = email.split('@')[0] || 'Usuário';
  const defaultClientName = emailUsername.charAt(0).toUpperCase() + emailUsername.slice(1);

  let pendingRole: string | null = null;
  try {
    if (typeof window !== 'undefined') {
      pendingRole = localStorage.getItem('bomprojeto_pending_role');
      if (pendingRole) {
        localStorage.removeItem('bomprojeto_pending_role');
      }
    }
  } catch {}

  const validRoles: UserProfile['role'][] = ['admin', 'gestor', 'media_buyer', 'client'];
  const rawRole = isOwner
    ? 'admin'
    : extraProfileData?.role || pendingRole || 'media_buyer';

  const assignedRole: UserProfile['role'] = validRoles.includes(rawRole as any)
    ? (rawRole as UserProfile['role'])
    : 'media_buyer';

  // Impede que qualquer usuário não-proprietário receba role 'admin'
  const safeRole: UserProfile['role'] = !isOwner && assignedRole === 'admin' ? 'media_buyer' : assignedRole;

  return {
    id: fbUser.uid,
    name: isOwner
      ? 'Henrique Ferraz'
      : clampStr(extraProfileData?.name || fbUser.displayName || defaultClientName, 120),
    email,
    role: safeRole,
    teamRole: isOwner ? 'admin' : extraProfileData?.teamRole || 'ceo',
    phone: extraProfileData?.phone || fbUser.phoneNumber || undefined,
    workshopName: isOwner
      ? 'Nexus Performance & Automações'
      : clampStr(extraProfileData?.workshopName || 'Minha Empresa', 150),
    avatarUrl: extraProfileData?.avatarUrl || fbUser.photoURL || undefined,
    plan: isOwner ? 'escala' : extraProfileData?.plan || 'free',
    pixKey: extraProfileData?.pixKey,
    pixKeyType: extraProfileData?.pixKeyType,
  };
}

/**
 * Garante que o documento do usuário exista em /users/{uid} no Firestore
 * seguindo estritamente as regras de segurança e o blueprint.
 */
export async function syncUserProfileInFirestore(
  fbUser: User
): Promise<{
  profile: UserProfile;
  onboardingStatus: 'pending_onboarding' | 'active';
  activeTenantId?: string;
}> {
  const uid = fbUser.uid;
  const email = (fbUser.email || '').trim().toLowerCase();
  const isOwner = email === SAAS_OWNER_EMAIL.toLowerCase();
  const userPath = `users/${uid}`;
  const userRef = doc(db, 'users', uid);

  let existingData: Record<string, any> | null = null;

  try {
    const snap = await getDoc(userRef);
    if (snap.exists()) {
      existingData = snap.data();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  if (existingData) {
    // Atualiza avatar ou nome somente se necessário, mantendo os campos imutáveis intactos
    const mapped = mapFirebaseUserToProfile(fbUser, existingData as Partial<UserProfile>);
    const onboardingStatus: 'pending_onboarding' | 'active' =
      isOwner || existingData.onboardingStatus === 'active'
        ? 'active'
        : 'pending_onboarding';

    return {
      profile: mapped,
      onboardingStatus,
      activeTenantId: existingData.activeTenantId,
    };
  }

  // Novo usuário autenticado -> cria perfil inicial no Firestore
  const mappedNew = mapFirebaseUserToProfile(fbUser);
  const initialOnboarding: 'pending_onboarding' | 'active' = isOwner
    ? 'active'
    : 'pending_onboarding';

  const newDocPayload = stripUndefined({
    uid,
    name: clampStr(mappedNew.name || 'Usuário', 120),
    email: clampStr(email, 180),
    role: mappedNew.role,
    teamRole: mappedNew.teamRole,
    workshopName: mappedNew.workshopName ? clampStr(mappedNew.workshopName, 150) : undefined,
    phone: mappedNew.phone ? clampStr(mappedNew.phone, 40) : undefined,
    avatarUrl: mappedNew.avatarUrl ? clampStr(mappedNew.avatarUrl, 500) : undefined,
    plan: isOwner ? 'escala' : 'free',
    onboardingStatus: initialOnboarding,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  try {
    await setDoc(userRef, newDocPayload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, userPath);
  }

  return {
    profile: mappedNew,
    onboardingStatus: initialOnboarding,
  };
}

/**
 * Busca o tenant ativo do usuário no Firestore.
 */
export async function getUserPrimaryTenant(uid: string): Promise<{
  id: string;
  name: string;
  slug: string;
  plan: string;
} | null> {
  const path = 'tenants';
  try {
    const q = query(collection(db, path), where('ownerId', '==', uid), limit(5));
    const snap = await getDocs(q);
    if (snap.empty) return null;
    const first = snap.docs[0].data();
    return {
      id: first.id,
      name: first.name,
      slug: first.slug,
      plan: first.plan || 'free',
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

/**
 * Cria Tenant + Membership + Workspace inicial para o usuário recém-cadastrado (Onboarding)
 * e atualiza o status do perfil para 'active'.
 */
export async function completeUserOnboardingInFirestore(
  fbUser: User,
  companyName: string
): Promise<{ tenantId: string; tenantName: string; tenantSlug: string }> {
  const uid = fbUser.uid;
  const email = (fbUser.email || '').trim().toLowerCase();
  const isOwner = email === SAAS_OWNER_EMAIL.toLowerCase();
  const safeName = clampStr(companyName.trim() || 'Minha Empresa', 120);
  const tenantId = sanitizeFirestoreId(`tenant-${uid.slice(0, 18)}-${Date.now().toString(36)}`);
  const slug = sanitizeFirestoreId(safeName.toLowerCase(), 'empresa');

  const tenantRef = doc(db, 'tenants', tenantId);
  try {
    await setDoc(tenantRef, {
      id: tenantId,
      ownerId: uid,
      ownerEmail: clampStr(email, 180),
      name: safeName,
      slug,
      plan: isOwner ? 'escala' : 'free',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `tenants/${tenantId}`);
  }

  const membershipRef = doc(db, 'tenants', tenantId, 'memberships', uid);
  try {
    await setDoc(membershipRef, {
      userId: uid,
      tenantId,
      email: clampStr(email, 180),
      name: clampStr(fbUser.displayName || safeName, 120),
      role: isOwner ? 'admin' : 'ceo',
      status: 'active',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `tenants/${tenantId}/memberships/${uid}`);
  }

  const userRef = doc(db, 'users', uid);
  try {
    await updateDoc(userRef, {
      workshopName: safeName,
      onboardingStatus: 'active',
      activeTenantId: tenantId,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${uid}`);
  }

  return { tenantId, tenantName: safeName, tenantSlug: slug };
}

/**
 * Login oficial via Google usando Firebase Auth signInWithPopup (compatível com iframe).
 */
export async function signInWithGoogle(): Promise<UserProfile> {
  try {
    const result = await signInWithPopup(auth, googleProvider);
    const fbUser = result.user;
    if (!fbUser || !fbUser.email) {
      throw new Error('Não foi possível obter os dados da sua Conta Google.');
    }

    const { profile } = await syncUserProfileInFirestore(fbUser);
    return profile;
  } catch (err: any) {
    const code = err?.code || '';
    if (code === 'auth/popup-blocked') {
      throw new Error('O bloqueador de pop-ups impediu a abertura do login do Google. Permita pop-ups para este site e tente novamente.');
    }
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      throw new Error('Login com Google cancelado antes da conclusão.');
    }
    if (code === 'auth/unauthorized-domain') {
      throw new Error('Domínio não autorizado no Firebase Authentication. Adicione este domínio em Authentication > Settings > Authorized domains.');
    }
    throw new Error(err?.message || 'Erro ao autenticar com o Google via Firebase.');
  }
}

/**
 * Logout oficial do Firebase Auth com limpeza de estado local.
 */
export async function signOutFirebase(): Promise<void> {
  await signOut(auth);
}

/**
 * Observer em tempo real do estado de autenticação do Firebase.
 */
export function subscribeToAuthState(
  callback: (user: UserProfile | null, fbUser: User | null) => void
): () => void {
  return onAuthStateChanged(auth, async (fbUser) => {
    if (!fbUser) {
      callback(null, null);
      return;
    }

    try {
      const { profile } = await syncUserProfileInFirestore(fbUser);
      callback(profile, fbUser);
    } catch (err) {
      console.warn('[Firebase Auth Sync Notice]:', err);
      callback(mapFirebaseUserToProfile(fbUser), fbUser);
    }
  });
}
