/**
 * @file authMiddleware.ts
 * @description Middleware de autenticação e verificação de sessão do Firebase executado
 * antes ou durante a inicialização da aplicação. Valida se o usuário está autenticado e
 * se possui tenant ativo no Firestore, redirecionando para /login ou /onboarding se necessário.
 */

import { User, onAuthStateChanged } from 'firebase/auth';
import { auth } from './firebaseClient';
import { getUserPrimaryTenant } from './firebaseAuth';
import { SAAS_OWNER_EMAIL } from '../types';

export interface AuthMiddlewareResult {
  user: User | null;
  isAuthenticated: boolean;
  hasWorkspace: boolean;
  isSuperAdmin: boolean;
  redirectRoute?: '/login' | '/onboarding' | '/dashboard' | '/admin';
}

function waitForInitialAuthUser(): Promise<User | null> {
  if (auth.currentUser) return Promise.resolve(auth.currentUser);
  return new Promise((resolve) => {
    const unsubscribe = onAuthStateChanged(auth, (u) => {
      unsubscribe();
      resolve(u);
    });
  });
}

/**
 * Verifica o estado atual da sessão e do tenant no Firebase antes da montagem da aplicação.
 */
export async function verifyAuthAndTenantSession(): Promise<AuthMiddlewareResult> {
  try {
    const user = await waitForInitialAuthUser();

    if (!user) {
      try {
        localStorage.removeItem('bomprojeto_user');
        localStorage.removeItem('bomprojeto_user_email');
      } catch {}

      return {
        user: null,
        isAuthenticated: false,
        hasWorkspace: false,
        isSuperAdmin: false,
        redirectRoute: '/login',
      };
    }

    const email = (user.email || '').trim().toLowerCase();
    const isSuperAdmin =
      email === SAAS_OWNER_EMAIL.toLowerCase() && user.emailVerified === true;

    if (isSuperAdmin) {
      return {
        user,
        isAuthenticated: true,
        hasWorkspace: true,
        isSuperAdmin: true,
        redirectRoute: '/admin',
      };
    }

    const primaryTenant = await getUserPrimaryTenant(user.uid);
    const hasWorkspace = Boolean(primaryTenant?.id);

    if (!hasWorkspace) {
      return {
        user,
        isAuthenticated: true,
        hasWorkspace: false,
        isSuperAdmin: false,
        redirectRoute: '/onboarding',
      };
    }

    return {
      user,
      isAuthenticated: true,
      hasWorkspace: true,
      isSuperAdmin: false,
      redirectRoute: '/dashboard',
    };
  } catch (err) {
    console.error('[AuthMiddleware] Erro ao verificar sessão Firebase:', err);
    return {
      user: null,
      isAuthenticated: false,
      hasWorkspace: false,
      isSuperAdmin: false,
      redirectRoute: '/login',
    };
  }
}

/**
 * Função utilitária para navegação baseada no middleware ao iniciar o app.
 */
export function applyAuthMiddlewareNavigation(result: AuthMiddlewareResult): void {
  if (typeof window === 'undefined') return;

  const currentHash = window.location.hash;

  if (!result.isAuthenticated || result.redirectRoute === '/login') {
    if (
      !currentHash.includes('login') &&
      !currentHash.includes('landing') &&
      !currentHash.includes('termos') &&
      !currentHash.includes('privacidade')
    ) {
      window.location.hash = '#landing';
    }
  } else if (result.redirectRoute === '/onboarding') {
    if (!currentHash.includes('onboarding')) {
      window.location.hash = '#onboarding';
    }
  } else if (result.isSuperAdmin && currentHash === '#landing') {
    window.location.hash = '#admin';
  }
}
