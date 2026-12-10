import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  limit,
  onSnapshot,
  serverTimestamp,
} from 'firebase/firestore';
import {
  auth,
  db,
  OperationType,
  handleFirestoreError,
  sanitizeFirestoreId,
  clampStr,
  stripUndefined,
} from '../lib/firebaseClient';
import {
  Project,
  ProjectUpdate,
  ProjectStage,
  SupportAlert,
  Workspace,
  SAAS_OWNER_EMAIL,
} from '../types';

export interface DatabaseResult<T> {
  data: T | null;
  error: Error | null;
}

function isCurrentUserVerifiedAdmin(): boolean {
  const user = auth.currentUser;
  if (!user || !user.email) return false;
  return (
    user.email.trim().toLowerCase() === SAAS_OWNER_EMAIL.toLowerCase() &&
    user.emailVerified === true
  );
}

/**
 * Converte um documento Firestore de projeto para o tipo Project da aplicação.
 */
function docToProject(docId: string, raw: Record<string, any>): Project {
  return {
    id: raw.id || docId,
    code: raw.code || '#OS-000',
    clientName: raw.clientName || '',
    clientPhone: raw.clientPhone || '',
    title: raw.title || '',
    category: raw.category || 'media_buyer',
    templateId: raw.templateId,
    industrySector: raw.industrySector,
    unit: raw.unit || 'Matriz',
    status: raw.status || 'em_andamento',
    isDeleted: Boolean(raw.isDeleted),
    deletedAt: raw.deletedAt,
    deletedBy: raw.deletedBy,
    previousStatus: raw.previousStatus,
    workspaceId: raw.workspaceId || 'ws-matriz',
    workspaceName: raw.workspaceName,
    ownerEmail: raw.ownerEmail,
    userId: raw.ownerId,
    currentStage: raw.currentStage || 'Briefing',
    progressPercent: typeof raw.progressPercent === 'number' ? raw.progressPercent : 0,
    deliveryDate: raw.deliveryDate || '',
    contractDate: raw.contractDate || '',
    totalValue: typeof raw.totalValue === 'number' ? raw.totalValue : 0,
    pixKey: raw.pixKey,
    pixKeyType: raw.pixKeyType,
    billingNotificationsEnabled: raw.billingNotificationsEnabled ?? true,
    installments: Array.isArray(raw.installments) ? raw.installments : [],
    stages: Array.isArray(raw.stages) ? raw.stages : [],
    updates: Array.isArray(raw.updates) ? raw.updates : [],
    lastInteractionText: raw.lastInteractionText || '',
    lastInteractionDate: raw.lastInteractionDate || '',
    lastInteractionType: raw.lastInteractionType || 'whatsapp',
    daysWithoutUpdate: typeof raw.daysWithoutUpdate === 'number' ? raw.daysWithoutUpdate : 0,
    needsAttention: Boolean(raw.needsAttention),
    roomDetails: raw.roomDetails,
    documents: Array.isArray(raw.documents) ? raw.documents : [],
  };
}

/**
 * Normaliza e sanitiza um objeto Project para gravação estrita no Firestore
 * respeitando limites de tamanho e chaves do firebase-blueprint.json.
 */
function buildProjectFirestorePayload(
  projectId: string,
  ownerId: string,
  ownerEmail: string,
  payload: Partial<Project>,
  isCreate: boolean
): Record<string, any> {
  const validPixTypes = ['cpf', 'cnpj', 'email', 'phone', 'random', 'custom'];
  const validInteractionTypes = ['whatsapp', 'balcao', 'telefone'];
  const validPrevStatuses = ['proposta_aprovada', 'em_andamento', 'atencao', 'concluido'];
  const validStatuses = ['proposta_aprovada', 'em_andamento', 'atencao', 'concluido', 'excluido'];

  const safeStatus = validStatuses.includes(payload.status as any)
    ? payload.status
    : 'em_andamento';

  const safeWorkspaceId =
    payload.workspaceId && payload.workspaceId !== 'all'
      ? sanitizeFirestoreId(payload.workspaceId, 'ws-matriz')
      : undefined;

  const base = stripUndefined({
    id: projectId,
    ownerId,
    ownerEmail: clampStr(ownerEmail.toLowerCase(), 180),
    workspaceId: safeWorkspaceId,
    workspaceName: payload.workspaceName ? clampStr(payload.workspaceName, 120) : undefined,
    code: clampStr(payload.code || `#OS-${Date.now().toString().slice(-4)}`, 40),
    clientName: clampStr(payload.clientName || 'Cliente', 150),
    clientPhone: payload.clientPhone ? clampStr(payload.clientPhone, 40) : undefined,
    title: clampStr(payload.title || 'Projeto', 200),
    category: payload.category ? clampStr(String(payload.category), 60) : undefined,
    templateId: payload.templateId ? clampStr(payload.templateId, 128) : undefined,
    industrySector: payload.industrySector ? clampStr(payload.industrySector, 80) : undefined,
    unit: payload.unit ? clampStr(payload.unit, 80) : undefined,
    status: safeStatus,
    isDeleted: Boolean(payload.isDeleted),
    deletedAt: payload.deletedAt ? clampStr(payload.deletedAt, 60) : undefined,
    deletedBy: payload.deletedBy ? clampStr(payload.deletedBy, 180) : undefined,
    previousStatus: validPrevStatuses.includes(payload.previousStatus as any)
      ? payload.previousStatus
      : undefined,
    currentStage: payload.currentStage ? clampStr(payload.currentStage, 120) : undefined,
    progressPercent: Math.min(100, Math.max(0, Number(payload.progressPercent ?? 0))),
    deliveryDate: payload.deliveryDate ? clampStr(payload.deliveryDate, 40) : undefined,
    contractDate: payload.contractDate ? clampStr(payload.contractDate, 40) : undefined,
    totalValue: Math.max(0, Number(payload.totalValue ?? 0)),
    pixKey: payload.pixKey ? clampStr(payload.pixKey, 140) : undefined,
    pixKeyType: validPixTypes.includes(payload.pixKeyType as any) ? payload.pixKeyType : undefined,
    billingNotificationsEnabled: payload.billingNotificationsEnabled ?? true,
    lastInteractionText: payload.lastInteractionText
      ? clampStr(payload.lastInteractionText, 500)
      : undefined,
    lastInteractionDate: payload.lastInteractionDate
      ? clampStr(payload.lastInteractionDate, 60)
      : undefined,
    lastInteractionType: validInteractionTypes.includes(payload.lastInteractionType as any)
      ? payload.lastInteractionType
      : undefined,
    daysWithoutUpdate:
      typeof payload.daysWithoutUpdate === 'number' ? payload.daysWithoutUpdate : undefined,
    needsAttention:
      typeof payload.needsAttention === 'boolean' ? payload.needsAttention : undefined,
    installments: Array.isArray(payload.installments)
      ? payload.installments.slice(0, 24)
      : undefined,
    stages: Array.isArray(payload.stages) ? payload.stages.slice(0, 30) : undefined,
    updates: Array.isArray(payload.updates) ? payload.updates.slice(0, 50) : undefined,
    documents: Array.isArray(payload.documents) ? payload.documents.slice(0, 30) : undefined,
    roomDetails: payload.roomDetails && typeof payload.roomDetails === 'object' ? payload.roomDetails : undefined,
    updatedAt: serverTimestamp(),
  });

  if (isCreate) {
    base.createdAt = serverTimestamp();
  }

  return base;
}

// ==============================================================================
// 1. LEITURA DE PROJETOS (FIRESTORE)
// ==============================================================================

export async function getProjects(filters?: {
  workspaceId?: string;
  userId?: string;
  status?: string;
  search?: string;
  limit?: number;
}): Promise<DatabaseResult<Project[]>> {
  const uid = auth.currentUser?.uid;
  if (!uid) {
    return { data: [], error: null };
  }

  const path = 'projects';
  try {
    const isAdmin = isCurrentUserVerifiedAdmin();
    const maxItems = filters?.limit || 100;

    const q = isAdmin
      ? query(collection(db, path), limit(maxItems))
      : query(collection(db, path), where('ownerId', '==', uid), limit(maxItems));

    const snapshot = await getDocs(q);
    let results = snapshot.docs.map((d) => docToProject(d.id, d.data()));

    if (filters?.workspaceId && filters.workspaceId !== 'all') {
      results = results.filter((p) => p.workspaceId === filters.workspaceId);
    }

    if (filters?.status) {
      results = results.filter((p) => p.status === filters.status);
    }

    if (filters?.search) {
      const term = filters.search.toLowerCase();
      results = results.filter(
        (p) =>
          p.clientName.toLowerCase().includes(term) ||
          p.code.toLowerCase().includes(term) ||
          p.title.toLowerCase().includes(term)
      );
    }

    return { data: results, error: null };
  } catch (error: any) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function getProjectById(identifier: string): Promise<DatabaseResult<Project>> {
  const uid = auth.currentUser?.uid;
  if (!uid) {
    return { data: null, error: new Error('Usuário não autenticado.') };
  }

  const cleanId = sanitizeFirestoreId(identifier);
  const path = `projects/${cleanId}`;

  try {
    const snap = await getDoc(doc(db, 'projects', cleanId));
    if (snap.exists()) {
      return { data: docToProject(snap.id, snap.data()), error: null };
    }

    // Fallback: busca por código do projeto dentro do escopo permitido
    const isAdmin = isCurrentUserVerifiedAdmin();
    const q = isAdmin
      ? query(collection(db, 'projects'), where('code', '==', identifier), limit(1))
      : query(
          collection(db, 'projects'),
          where('ownerId', '==', uid),
          where('code', '==', identifier),
          limit(1)
        );
    const listSnap = await getDocs(q);
    if (!listSnap.empty) {
      const first = listSnap.docs[0];
      return { data: docToProject(first.id, first.data()), error: null };
    }

    return { data: null, error: new Error('Projeto não encontrado.') };
  } catch (error: any) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

// ==============================================================================
// 2. INSERÇÃO & SINCRONIZAÇÃO DE PROJETOS (FIRESTORE)
// ==============================================================================

export async function createProject(
  payload: Partial<Project>,
  stagesList: Partial<ProjectStage>[] = []
): Promise<DatabaseResult<Project>> {
  const uid = auth.currentUser?.uid;
  const email = auth.currentUser?.email || payload.ownerEmail || '';
  if (!uid || !email) {
    return { data: null, error: new Error('É necessário estar autenticado para criar um projeto.') };
  }

  const projectId = sanitizeFirestoreId(
    payload.id || `proj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  );
  const path = `projects/${projectId}`;

  try {
    const docData = buildProjectFirestorePayload(
      projectId,
      uid,
      email,
      {
        ...payload,
        stages: stagesList.length > 0 ? (stagesList as ProjectStage[]) : payload.stages,
      },
      true
    );

    await setDoc(doc(db, 'projects', projectId), docData);

    // Persiste etapas na subcoleção /projects/{projectId}/stages/{stageId}
    if (stagesList.length > 0) {
      for (let i = 0; i < Math.min(stagesList.length, 30); i++) {
        const stg = stagesList[i];
        const stageId = sanitizeFirestoreId(stg.id || `stage-${i + 1}`);
        const stagePath = `projects/${projectId}/stages/${stageId}`;
        try {
          await setDoc(
            doc(db, 'projects', projectId, 'stages', stageId),
            stripUndefined({
              id: stageId,
              projectId,
              stageNumber: i + 1,
              name: clampStr(stg.name || `Etapa ${i + 1}`, 120),
              description: stg.description ? clampStr(stg.description, 500) : '',
              status: stg.status || (i === 0 ? 'current' : 'upcoming'),
              actionType: stg.action_type ? clampStr(stg.action_type, 60) : 'notification_only',
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            })
          );
        } catch (stageErr) {
          handleFirestoreError(stageErr, OperationType.CREATE, stagePath);
        }
      }
    }

    const createdSnap = await getDoc(doc(db, 'projects', projectId));
    return {
      data: createdSnap.exists()
        ? docToProject(createdSnap.id, createdSnap.data())
        : docToProject(projectId, docData),
      error: null,
    };
  } catch (error: any) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

/**
 * Sincroniza um projeto existente (ex: retornado pela API ou alterado localmente) para o Firestore.
 */
export async function upsertProjectInFirestore(project: Project): Promise<void> {
  const uid = auth.currentUser?.uid;
  const email = auth.currentUser?.email || project.ownerEmail || '';
  if (!uid || !email) return;

  const projectId = sanitizeFirestoreId(project.id);
  const path = `projects/${projectId}`;
  const ref = doc(db, 'projects', projectId);

  try {
    const existingSnap = await getDoc(ref);
    if (!existingSnap.exists()) {
      const payload = buildProjectFirestorePayload(projectId, uid, email, project, true);
      await setDoc(ref, payload);
    } else {
      const existingData = existingSnap.data();
      const targetOwnerId = existingData.ownerId || uid;
      const targetOwnerEmail = existingData.ownerEmail || email;
      const payload = buildProjectFirestorePayload(
        projectId,
        targetOwnerId,
        targetOwnerEmail,
        project,
        false
      );
      await updateDoc(ref, payload);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateProject(
  projectId: string,
  updates: Partial<Project>
): Promise<DatabaseResult<Project>> {
  const uid = auth.currentUser?.uid;
  if (!uid) {
    return { data: null, error: new Error('Usuário não autenticado.') };
  }

  const cleanId = sanitizeFirestoreId(projectId);
  const path = `projects/${cleanId}`;
  const ref = doc(db, 'projects', cleanId);

  try {
    const existingSnap = await getDoc(ref);
    if (!existingSnap.exists()) {
      return { data: null, error: new Error('Projeto não encontrado no Firestore.') };
    }

    const currentData = existingSnap.data();
    const merged: Partial<Project> = {
      ...docToProject(existingSnap.id, currentData),
      ...updates,
    };
    const payload = buildProjectFirestorePayload(
      cleanId,
      currentData.ownerId,
      currentData.ownerEmail,
      merged,
      false
    );

    await updateDoc(ref, payload);
    const updatedSnap = await getDoc(ref);
    return {
      data: updatedSnap.exists() ? docToProject(updatedSnap.id, updatedSnap.data()) : null,
      error: null,
    };
  } catch (error: any) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteProject(
  projectId: string,
  deletedBy = 'Administrador'
): Promise<DatabaseResult<boolean>> {
  const res = await updateProject(projectId, {
    isDeleted: true,
    status: 'excluido',
    deletedAt: new Date().toISOString(),
    deletedBy,
  });
  return { data: Boolean(res.data), error: res.error };
}

export async function addProjectUpdate(
  projectId: string,
  update: Omit<ProjectUpdate, 'id'>
): Promise<DatabaseResult<ProjectUpdate>> {
  const uid = auth.currentUser?.uid;
  if (!uid) {
    return { data: null, error: new Error('Usuário não autenticado.') };
  }

  const cleanProjectId = sanitizeFirestoreId(projectId);
  const updateId = sanitizeFirestoreId(`upd-${Date.now().toString(36)}`);
  const path = `projects/${cleanProjectId}/updates/${updateId}`;

  try {
    await setDoc(
      doc(db, 'projects', cleanProjectId, 'updates', updateId),
      stripUndefined({
        id: updateId,
        projectId: cleanProjectId,
        author: clampStr(update.author || 'Equipe', 120),
        role: update.role ? clampStr(update.role, 60) : undefined,
        stageId: update.stageId ? clampStr(update.stageId, 128) : undefined,
        stageName: update.stageName ? clampStr(update.stageName, 120) : undefined,
        message: clampStr(update.message || 'Atualização registrada.', 2000),
        whatsappSent: Boolean(update.whatsappSent),
        createdAt: serverTimestamp(),
      })
    );

    return {
      data: {
        id: updateId,
        ...update,
      },
      error: null,
    };
  } catch (error: any) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

// ==============================================================================
// 3. WORKSPACES & SUPPORT ALERTS (FIRESTORE)
// ==============================================================================

export async function getWorkspacesFromFirestore(): Promise<Workspace[]> {
  const uid = auth.currentUser?.uid;
  if (!uid) return [];
  const path = 'workspaces';

  try {
    const isAdmin = isCurrentUserVerifiedAdmin();
    const q = isAdmin
      ? query(collection(db, path), limit(50))
      : query(collection(db, path), where('ownerId', '==', uid), limit(50));

    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: data.id || d.id,
        name: data.name || 'Workspace',
        slug: data.slug || d.id,
        segment: data.segment || 'projetos',
        segmentLabel: data.segmentLabel || 'Projetos Gerais',
        type: data.type || 'matriz',
        city: data.city,
        state: data.state,
        phone: data.phone,
        address: data.address,
        colorTheme: data.colorTheme,
        isDefault: data.isDefault,
        activeProjectsCount: data.activeProjectsCount ?? 0,
        createdAt:
          typeof data.createdAt === 'string'
            ? data.createdAt
            : data.createdAt?.toDate?.()?.toISOString?.() || new Date().toISOString(),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function upsertWorkspaceInFirestore(workspace: Workspace): Promise<void> {
  const uid = auth.currentUser?.uid;
  const email = auth.currentUser?.email || '';
  if (!uid || !email) return;

  const wsId = sanitizeFirestoreId(workspace.id);
  const path = `workspaces/${wsId}`;
  const ref = doc(db, 'workspaces', wsId);

  try {
    const snap = await getDoc(ref);
    const validSegments = ['marketing_agency', 'ai_agency', 'media_buyer', 'projetos', 'outro'];
    const validTypes = ['matriz', 'filial', 'segmento'];

    const payload = stripUndefined({
      id: wsId,
      ownerId: snap.exists() ? snap.data().ownerId : uid,
      ownerEmail: clampStr(snap.exists() ? snap.data().ownerEmail : email.toLowerCase(), 180),
      name: clampStr(workspace.name || 'Workspace', 120),
      slug: sanitizeFirestoreId(workspace.slug || workspace.name || wsId, 'workspace'),
      segment: validSegments.includes(workspace.segment) ? workspace.segment : 'projetos',
      segmentLabel: clampStr(workspace.segmentLabel || 'Projetos Gerais', 100),
      type: validTypes.includes(workspace.type) ? workspace.type : 'matriz',
      city: workspace.city ? clampStr(workspace.city, 100) : undefined,
      state: workspace.state ? clampStr(workspace.state, 40) : undefined,
      phone: workspace.phone ? clampStr(workspace.phone, 40) : undefined,
      address: workspace.address ? clampStr(workspace.address, 240) : undefined,
      colorTheme: workspace.colorTheme ? clampStr(workspace.colorTheme, 40) : undefined,
      isDefault: typeof workspace.isDefault === 'boolean' ? workspace.isDefault : undefined,
      activeProjectsCount:
        typeof workspace.activeProjectsCount === 'number'
          ? workspace.activeProjectsCount
          : undefined,
      updatedAt: serverTimestamp(),
    });

    if (!snap.exists()) {
      payload.createdAt = serverTimestamp();
      await setDoc(ref, payload);
    } else {
      await updateDoc(ref, payload);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteWorkspaceInFirestore(workspaceId: string): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  const wsId = sanitizeFirestoreId(workspaceId);
  const path = `workspaces/${wsId}`;
  try {
    await deleteDoc(doc(db, 'workspaces', wsId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function getSupportAlertsFromFirestore(): Promise<SupportAlert[]> {
  const uid = auth.currentUser?.uid;
  if (!uid) return [];
  const path = 'support_alerts';

  try {
    const isAdmin = isCurrentUserVerifiedAdmin();
    const q = isAdmin
      ? query(collection(db, path), limit(50))
      : query(collection(db, path), where('ownerId', '==', uid), limit(50));

    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: data.id || d.id,
        projectId: data.projectId,
        projectCode: data.projectCode,
        clientName: data.clientName,
        clientPhone: data.clientPhone || '',
        message: data.message,
        timestamp: data.timestamp || '',
        date: data.date || '',
        isRead: Boolean(data.isRead),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createSupportAlertInFirestore(alert: SupportAlert): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  const alertId = sanitizeFirestoreId(alert.id || `supp-${Date.now()}`);
  const projectId = sanitizeFirestoreId(alert.projectId);
  const path = `support_alerts/${alertId}`;

  try {
    await setDoc(
      doc(db, 'support_alerts', alertId),
      stripUndefined({
        id: alertId,
        ownerId: uid,
        projectId,
        projectCode: clampStr(alert.projectCode || '#OS', 40),
        clientName: clampStr(alert.clientName || 'Cliente', 150),
        clientPhone: alert.clientPhone ? clampStr(alert.clientPhone, 40) : undefined,
        message: clampStr(alert.message || 'Cliente precisa de suporte', 500),
        timestamp: alert.timestamp ? clampStr(alert.timestamp, 60) : undefined,
        date: alert.date ? clampStr(alert.date, 40) : undefined,
        isRead: Boolean(alert.isRead),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function dismissSupportAlertInFirestore(alertId: string): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  const cleanId = sanitizeFirestoreId(alertId);
  const path = `support_alerts/${cleanId}`;
  try {
    await deleteDoc(doc(db, 'support_alerts', cleanId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ==============================================================================
// 4. REALTIME (FIRESTORE onSnapshot COM ERROR CALLBACK)
// ==============================================================================

export function subscribeToProjectRealtime(
  projectId: string,
  onUpdate: (payload: { eventType: string; newRecord: any; oldRecord: any }) => void
): () => void {
  const uid = auth.currentUser?.uid;
  if (!uid) return () => {};

  const cleanId = sanitizeFirestoreId(projectId);
  const path = `projects/${cleanId}`;

  const unsubProject = onSnapshot(
    doc(db, 'projects', cleanId),
    (snap) => {
      if (snap.exists()) {
        onUpdate({
          eventType: 'UPDATE',
          newRecord: docToProject(snap.id, snap.data()),
          oldRecord: null,
        });
      }
    },
    (error) => {
      handleFirestoreError(error, OperationType.GET, path);
    }
  );

  const updatesPath = `projects/${cleanId}/updates`;
  const updatesQuery = query(collection(db, updatesPath), limit(50));
  const unsubUpdates = onSnapshot(
    updatesQuery,
    (snapshot) => {
      snapshot.docChanges().forEach((change) => {
        if (change.type === 'added') {
          onUpdate({
            eventType: 'NEW_TIMELINE_UPDATE',
            newRecord: change.doc.data(),
            oldRecord: null,
          });
        }
      });
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, updatesPath);
    }
  );

  return () => {
    unsubProject();
    unsubUpdates();
  };
}

export function subscribeToSupportAlerts(
  onNewAlert: (alert: SupportAlert) => void
): () => void {
  const uid = auth.currentUser?.uid;
  if (!uid) return () => {};

  const path = 'support_alerts';
  const isAdmin = isCurrentUserVerifiedAdmin();
  const alertsQuery = isAdmin
    ? query(collection(db, path), limit(50))
    : query(collection(db, path), where('ownerId', '==', uid), limit(50));

  return onSnapshot(
    alertsQuery,
    (snapshot) => {
      snapshot.docChanges().forEach((change) => {
        if (change.type === 'added') {
          const data = change.doc.data();
          onNewAlert({
            id: data.id || change.doc.id,
            projectId: data.projectId,
            projectCode: data.projectCode,
            clientName: data.clientName,
            clientPhone: data.clientPhone || '',
            message: data.message,
            timestamp: data.timestamp || '',
            date: data.date || '',
            isRead: Boolean(data.isRead),
          });
        }
      });
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}
