/**
 * @file AuthProvider.tsx
 * @description Provedor de Autenticação com Firebase Auth + Firestore, máquina de estados
 * determinística (Post-Login / Sign Up), isolamento estrito de tenants e verificação de superadmin.
 */

import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { User, onAuthStateChanged } from 'firebase/auth';
import { auth } from '../lib/firebaseClient';
import {
  syncUserProfileInFirestore,
  getUserPrimaryTenant,
  signInWithGoogle as firebaseSignInWithGoogle,
  signOutFirebase,
} from '../lib/firebaseAuth';
import { UserProfile, SAAS_OWNER_EMAIL } from '../types';

export type AuthRoutingState =
  | 'LOADING'
  | 'UNAUTHENTICATED'
  | 'NEEDS_ONBOARDING'
  | 'AUTHENTICATED'
  | 'SUPERADMIN';

interface TenantInfo {
  id: string;
  name: string;
  slug: string;
  role: string;
}

interface AuthContextType {
  authReady: boolean;
  user: User | null;
  userProfile: UserProfile | null;
  tenant: TenantInfo | null;
  routingState: AuthRoutingState;
  isLoading: boolean;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;
  refreshTenantContext: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [authReady, setAuthReady] = useState<boolean>(false);
  const [user, setUser] = useState<User | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [tenant, setTenant] = useState<TenantInfo | null>(null);
  const [routingState, setRoutingState] = useState<AuthRoutingState>('LOADING');
  const [isLoading, setIsLoading] = useState<boolean>(true);

  const resolveUserTenantAndState = useCallback(async (activeUser: User) => {
    try {
      const email = (activeUser.email || '').trim().toLowerCase();
      const isOwner =
        email === SAAS_OWNER_EMAIL.toLowerCase() && activeUser.emailVerified === true;

      const { profile, onboardingStatus } = await syncUserProfileInFirestore(activeUser);

      // Caso 4: Usuário Administrador da Plataforma (Superadmin)
      if (isOwner) {
        setUserProfile({
          ...profile,
          role: 'admin',
          teamRole: 'admin',
          plan: 'escala',
        });
        setTenant({
          id: 'tenant-superadmin-matriz',
          name: 'Matriz Superadmin',
          slug: 'matriz-superadmin',
          role: 'admin',
        });
        setRoutingState('SUPERADMIN');
        setAuthReady(true);
        setIsLoading(false);
        return;
      }

      // Caso 2 vs Caso 3: Verifica Tenant associado no Firestore
      const primaryTenant = await getUserPrimaryTenant(activeUser.uid);

      if (!primaryTenant && onboardingStatus === 'pending_onboarding') {
        setUserProfile(profile);
        setTenant(null);
        setRoutingState('NEEDS_ONBOARDING');
        setAuthReady(true);
        setIsLoading(false);
        return;
      }

      setUserProfile({
        ...profile,
        workshopName: primaryTenant?.name || profile.workshopName,
        plan: (primaryTenant?.plan as any) || profile.plan || 'free',
      });
      setTenant(
        primaryTenant
          ? {
              id: primaryTenant.id,
              name: primaryTenant.name,
              slug: primaryTenant.slug,
              role: profile.teamRole || 'ceo',
            }
          : null
      );
      setRoutingState('AUTHENTICATED');
      setAuthReady(true);
      setIsLoading(false);
    } catch (err) {
      console.error('[AuthProvider] Falha na resolução de estado do usuário:', err);
      setRoutingState('UNAUTHENTICATED');
      setAuthReady(true);
      setIsLoading(false);
    }
  }, []);

  const refreshTenantContext = async () => {
    if (user) {
      await resolveUserTenantAndState(user);
    }
  };

  useEffect(() => {
    let isMounted = true;

    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      if (!isMounted) return;

      if (fbUser) {
        setUser(fbUser);
        await resolveUserTenantAndState(fbUser);
      } else {
        setUser(null);
        setUserProfile(null);
        setTenant(null);
        setRoutingState('UNAUTHENTICATED');
        setAuthReady(true);
        setIsLoading(false);
      }
    });

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, [resolveUserTenantAndState]);

  const signInWithGoogle = async () => {
    await firebaseSignInWithGoogle();
  };

  const signOut = async () => {
    try {
      try {
        localStorage.clear();
        sessionStorage.clear();
      } catch {}

      await signOutFirebase();

      setUser(null);
      setUserProfile(null);
      setTenant(null);
      setRoutingState('UNAUTHENTICATED');
      setIsLoading(false);

      if (typeof window !== 'undefined') {
        window.location.hash = '#landing';
      }
    } catch (err) {
      console.error('[SignOut Error]:', err);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        authReady,
        user,
        userProfile,
        tenant,
        routingState,
        isLoading,
        signInWithGoogle,
        signOut,
        refreshTenantContext,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth deve ser utilizado dentro de um AuthProvider');
  }
  return context;
};
