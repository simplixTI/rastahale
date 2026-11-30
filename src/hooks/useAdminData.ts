import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { FunctionsHttpError } from "@supabase/supabase-js";
import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import type { Database } from "@/lib/database.types";
import { bunnyVideoIdFromUrl, deleteBunnyVideo, lessonThumbnail } from "@/lib/bunnyStream";
import {
  videos as mockVideos,
  mockUsers,
  mockPayments,
  mockPlans,
  instructors as mockInstructors,
  type Video,
  type Instructor,
} from "@/data/mockData";

// ── Helpers ────────────────────────────────────────────────────────────────

function isSupabaseUser(userId: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId);
}

/**
 * Modo demo = Supabase não configurado. Antes usava heurística de UUID no id do
 * usuário logado, mas o instrutor loga com id "inst-…" (não é UUID) e em
 * produção seus dados vivem no Supabase — o UUID marcaria "mock" por engano e o
 * Studio leria dados mock. isSupabaseUser() continua para checagens por-usuário.
 */
function isMockMode(): boolean {
  return !isSupabaseConfigured;
}

/** Chama a Edge Function "admin-instructors", única que pode criar logins. */
async function callInstructorsFunction<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke("admin-instructors", { body });
  if (!error) return data as T;
  if (error instanceof FunctionsHttpError) {
    const status = error.context.status;
    const detail = await error.context.json().then((b) => b?.error ?? "").catch(() => "");
    if (status === 404 && !detail) throw new Error('A função "admin-instructors" não está publicada no Supabase.');
    throw new Error(detail || `Erro ${status} ao salvar`);
  }
  throw new Error("Não foi possível falar com o servidor. Verifique a conexão.");
}

const toProfile = (u: typeof mockUsers[number]) => ({
  id:             u.id,
  name:           u.name,
  email:          u.email,
  avatar_url:     u.avatar,
  plan_name:      u.plan,
  status:         u.status,
  role:           "user" as const,
  join_date:      u.joinDate,
  last_access:    u.lastAccess,
  videos_watched: u.videosWatched,
  total_hours:    u.totalHours,
});

const toPayment = (p: typeof mockPayments[number]) => ({
  id:        p.id,
  user_id:   p.userId,
  user_name: p.userName,
  amount:    p.amount,
  method:    p.method,
  status:    p.status,
  date:      p.date,
  plan_name: p.plan,
});

const toPlan = (p: typeof mockPlans[number]) => ({
  id:          p.id,
  name:        p.name,
  price:       p.price,
  interval:    p.interval,
  features:    p.features,
  active:      p.active,
  categories:  p.categories,
  max_level:   p.maxLevel,
  users_count: p.usersCount,
});

// ── Admin: usuários ────────────────────────────────────────────────────────

export function useAdminUsers() {
  return useQuery({
    queryKey: ["admin-users"],
    queryFn: async () => {
      if (!isMockMode()) {
        const { data, error } = await supabase
          .from("profiles")
          .select("*")
          .order("join_date", { ascending: false });
        if (error) throw error;
        return (data ?? []).map((u) => ({
          id:             u.id,
          name:           u.name,
          email:          u.email,
          avatar_url:     u.avatar_url ?? "",
          plan_name:      u.plan_name ?? "Básico",
          status:         u.status as "ativo" | "inativo" | "pendente",
          role:           u.role as "user" | "admin",
          join_date:      u.join_date,
          last_access:    u.last_access,
          videos_watched: u.videos_watched ?? 0,
          total_hours:    Number(u.total_hours ?? 0),
        }));
      }
      return mockUsers.map(toProfile);
    },

  });
}

export function useUpdateUserStatus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ userId, status }: { userId: string; status: "ativo" | "inativo" | "pendente" }) => {
      if (isSupabaseUser(userId)) {
        const { error } = await supabase.from("profiles").update({ status }).eq("id", userId);
        // Propaga o erro em vez de mascarar com o mock (ver useCreateVideo).
        if (error) throw error;
      } else {
        const user = mockUsers.find((u) => u.id === userId);
        if (user) user.status = status;
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-users"] });
      qc.invalidateQueries({ queryKey: ["admin-dashboard"] });
    },
  });
}

export function useUpdateUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ userId, name, email, avatarUrl }: {
      userId: string; name: string; email: string; avatarUrl: string;
    }) => {
      if (isSupabaseUser(userId)) {
        const { error } = await supabase.from("profiles").update({ name, email, avatar_url: avatarUrl || undefined }).eq("id", userId);
        if (error) throw error;
      } else {
        const user = mockUsers.find((u) => u.id === userId);
        if (user) { user.name = name; user.email = email; if (avatarUrl) user.avatar = avatarUrl; }
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin-users"] }),
  });
}

export function useUpdateUserPlan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ userId, plan }: { userId: string; plan: string }) => {
      if (isSupabaseUser(userId)) {
        const { error } = await supabase.from("profiles").update({ plan_name: plan }).eq("id", userId);
        if (error) throw error;
      } else {
        const user = mockUsers.find((u) => u.id === userId);
        if (user) user.plan = plan;
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-users"] });
      qc.invalidateQueries({ queryKey: ["admin-dashboard"] });
    },
  });
}

// ── Admin: pagamentos ──────────────────────────────────────────────────────

export function useAdminPayments() {
  return useQuery({
    queryKey: ["admin-payments"],
    queryFn: async () => {
      if (!isMockMode()) {
        const { data, error } = await supabase
          .from("payments")
          .select("*")
          .order("date", { ascending: false })
          .order("created_at", { ascending: false });
        if (error) throw error;
        return (data ?? []).map((p) => ({
          id:        p.id,
          user_id:   p.user_id,
          user_name: p.user_name,
          amount:    Number(p.amount),
          method:    p.method as "PIX" | "Cartão" | "Boleto" | "Stripe" | "Appmax",
          status:    p.status as "pago" | "pendente" | "falhou",
          date:      p.date,
          plan_name: p.plan_name,
        }));
      }
      return mockPayments.map(toPayment);
    },

  });
}

export function useUpdatePaymentStatus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ paymentId, status }: { paymentId: string; status: "pago" | "pendente" | "falhou" }) => {
      if (!isMockMode()) {
        const { error } = await supabase.from("payments").update({ status }).eq("id", paymentId);
        // Em modo Supabase NÃO caímos para o mock em caso de erro: isso
        // mascarava falhas reais e a UI exibia sucesso sem salvar nada.
        // Propaga o erro para o onError da mutation (toast de erro).
        if (error) throw error;
        return;
      }
      const payment = mockPayments.find((p) => p.id === paymentId);
      if (payment) payment.status = status;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-payments"] });
      qc.invalidateQueries({ queryKey: ["admin-dashboard"] });
    },
  });
}

// ── Admin: vídeos ──────────────────────────────────────────────────────────

export function useAdminVideos() {
  return useQuery({
    queryKey: ["admin-videos"],
    queryFn: async () => {
      if (!isMockMode()) {
        const { data, error } = await supabase.from("videos").select("*");
        if (error) throw error;
        return (data ?? []).map((v) => ({
          id:               v.id,
          title:            v.title,
          description:      v.description ?? "",
          thumbnail:        lessonThumbnail(v.thumbnail, v.video_url),
          videoUrl:         v.video_url ?? null,
          duration:         v.duration,
          category:         v.category as string,
          subcategory:      v.subcategory,
          level:            v.level as "Iniciante" | "Intermediário" | "Avançado",
          instructorId:     v.instructor_id,
          visible:          v.visible,
          unlockByProgress: v.unlock_by_progress,
          requiredProgress: v.required_progress,
          releaseAt:        v.release_at ?? null,
        }));
      }
      return mockVideos.map((v) => ({ ...v, videoUrl: v.videoUrl ?? null }));
    },

  });
}

export function useToggleVideoVisibility() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ videoId, visible }: { videoId: string; visible: boolean }) => {
      if (!isMockMode()) {
        const { error } = await supabase.from("videos").update({ visible }).eq("id", videoId);
        // Propaga o erro em vez de mascarar com o mock (ver useCreateVideo).
        if (error) throw error;
        return;
      }
      const video = mockVideos.find((v) => v.id === videoId);
      if (video) video.visible = visible;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-videos"] });
      qc.invalidateQueries({ queryKey: ["videos"] });
      qc.invalidateQueries({ queryKey: ["admin-dashboard"] });
    },
  });
}

export function useToggleVideoLock() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ videoId, unlockByProgress, requiredProgress }: {
      videoId: string; unlockByProgress: boolean; requiredProgress: number;
    }) => {
      if (!isMockMode()) {
        const { error } = await supabase.from("videos").update({
          unlock_by_progress: unlockByProgress,
          required_progress:  requiredProgress,
        }).eq("id", videoId);
        // Propaga o erro em vez de mascarar com o mock (ver useCreateVideo).
        if (error) throw error;
        return;
      }
      const video = mockVideos.find((v) => v.id === videoId);
      if (video) { video.unlockByProgress = unlockByProgress; video.requiredProgress = requiredProgress; }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-videos"] });
      qc.invalidateQueries({ queryKey: ["videos"] });
    },
  });
}

export function useUpdateVideoThumbnail() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ videoId, thumbnail }: { videoId: string; thumbnail: string }) => {
      if (!isMockMode()) {
        const { error } = await supabase.from("videos").update({ thumbnail }).eq("id", videoId);
        // Propaga o erro em vez de mascarar com o mock (ver useCreateVideo).
        if (error) throw error;
        return;
      }
      const video = mockVideos.find((v) => v.id === videoId);
      if (video) video.thumbnail = thumbnail;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-videos"] });
      qc.invalidateQueries({ queryKey: ["videos"] });
    },
  });
}

export function useCreateVideo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (data: Omit<Video, "id"> & { videoUrl?: string | null }) => {
      const id = `v${Date.now()}`;
      if (!isMockMode()) {
        const row = {
          id,
          title:              data.title,
          description:        data.description,
          thumbnail:          data.thumbnail,
          video_url:          data.videoUrl ?? null,
          duration:           data.duration,
          category:           data.category,
          subcategory:        data.subcategory,
          level:              data.level,
          instructor_id:      data.instructorId,
          visible:            data.visible ?? true,
          unlock_by_progress: data.unlockByProgress ?? false,
          required_progress:  data.requiredProgress ?? 0,
          release_at:         data.releaseAt ?? null,
        };
        const { error } = await supabase.from("videos").insert(row);
        // Em modo Supabase NÃO caímos para o mock em caso de erro: isso
        // mascarava falhas reais (ex: coluna video_url ausente no banco) —
        // o modal fechava "com sucesso" mas nada era salvo. Propaga o erro
        // para a UI mostrar o toast e manter o modal aberto.
        if (error) throw error;
        return { id };
      }
      mockVideos.push({ ...data, id });
      return { id };
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-videos"] });
      qc.invalidateQueries({ queryKey: ["videos"] });
      qc.invalidateQueries({ queryKey: ["admin-dashboard"] });
    },
  });
}

export function useUpdateVideo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, videoUrl, ...data }: Partial<Video> & { id: string; videoUrl?: string | null }) => {
      const updates: Database["public"]["Tables"]["videos"]["Update"] = {};
      if (data.title       !== undefined) updates.title               = data.title;
      if (data.description !== undefined) updates.description         = data.description;
      if (data.thumbnail   !== undefined) updates.thumbnail           = data.thumbnail;
      if (videoUrl         !== undefined) updates.video_url           = videoUrl;
      if (data.duration    !== undefined) updates.duration            = data.duration;
      if (data.category    !== undefined) updates.category            = data.category;
      if (data.subcategory !== undefined) updates.subcategory         = data.subcategory;
      if (data.level       !== undefined) updates.level               = data.level;
      if (data.instructorId !== undefined) updates.instructor_id      = data.instructorId;
      if (data.visible     !== undefined) updates.visible             = data.visible;
      if (data.unlockByProgress !== undefined) updates.unlock_by_progress = data.unlockByProgress;
      if (data.requiredProgress !== undefined) updates.required_progress  = data.requiredProgress;
      if (data.releaseAt        !== undefined) updates.release_at         = data.releaseAt;

      if (!isMockMode()) {
        // Trocou o vídeo da aula: guarda o anterior para removê-lo do Bunny depois.
        let previousUrl: string | null | undefined;
        if (videoUrl !== undefined) {
          const { data: row } = await supabase.from("videos").select("video_url").eq("id", id).maybeSingle();
          previousUrl = row?.video_url;
        }
        const { error } = await supabase.from("videos").update(updates).eq("id", id);
        // Propaga o erro em vez de mascarar com o mock (ver useCreateVideo).
        if (error) throw error;
        const previousBunnyId = bunnyVideoIdFromUrl(previousUrl);
        if (previousBunnyId && previousBunnyId !== bunnyVideoIdFromUrl(videoUrl)) {
          // Melhor esforço: a aula já foi salva; uma falha só deixa o arquivo no Bunny.
          deleteBunnyVideo(previousBunnyId).catch(() => { /* órfão no Bunny */ });
        }
        return;
      }
      const idx = mockVideos.findIndex((v) => v.id === id);
      if (idx !== -1) {
        Object.assign(mockVideos[idx], data);
        if (videoUrl !== undefined) mockVideos[idx].videoUrl = videoUrl;
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-videos"] });
      qc.invalidateQueries({ queryKey: ["videos"] });
    },
  });
}

export function useDeleteVideo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      if (!isMockMode()) {
        // Lê a URL antes de apagar a linha para remover também o vídeo do Bunny.
        const { data: row } = await supabase.from("videos").select("video_url").eq("id", id).maybeSingle();
        const { error } = await supabase.from("videos").delete().eq("id", id);
        // Propaga o erro em vez de mascarar com o mock (ver useCreateVideo).
        if (error) throw error;
        const bunnyId = bunnyVideoIdFromUrl(row?.video_url);
        // Melhor esforço: a aula já foi excluída; uma falha só deixa o arquivo no Bunny.
        if (bunnyId) deleteBunnyVideo(bunnyId).catch(() => { /* órfão no Bunny */ });
        return;
      }
      const idx = mockVideos.findIndex((v) => v.id === id);
      if (idx !== -1) mockVideos.splice(idx, 1);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-videos"] });
      qc.invalidateQueries({ queryKey: ["videos"] });
      qc.invalidateQueries({ queryKey: ["admin-dashboard"] });
    },
  });
}

// ── Admin: planos ──────────────────────────────────────────────────────────

export function useAdminPlans() {
  return useQuery({
    queryKey: ["admin-plans"],
    queryFn: async () => {
      if (!isMockMode()) {
        const [plansRes, profilesRes] = await Promise.all([
          supabase.from("plans").select("*"),
          // Alunos com acesso em vigor, para contar assinantes por plano.
          supabase.from("profiles").select("plan_name").eq("status", "ativo").eq("role", "user"),
        ]);
        if (plansRes.error) throw plansRes.error;
        if (profilesRes.error) throw profilesRes.error;
        const counts = new Map<string, number>();
        (profilesRes.data ?? []).forEach((u) => counts.set(u.plan_name, (counts.get(u.plan_name) ?? 0) + 1));
        const data = plansRes.data;
        return (data ?? []).map((p) => ({
          id:          p.id,
          name:        p.name,
          price:       Number(p.price),
          interval:    p.interval as "mensal" | "trimestral" | "anual",
          features:    p.features ?? [],
          active:      p.active,
          categories:  p.categories ?? [],
          max_level:   p.max_level as "Iniciante" | "Intermediário" | "Avançado",
          users_count: counts.get(p.name) ?? 0,
        }));
      }
      return mockPlans.map(toPlan);
    },

  });
}

export function useCreatePlan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (data: {
      name: string; price: number; interval: "mensal" | "trimestral" | "anual";
      max_level: "Iniciante" | "Intermediário" | "Avançado";
      categories: string[]; features: string[]; active: boolean;
    }) => {
      const id = `plan-${Date.now()}`;
      if (!isMockMode()) {
        const { error } = await supabase.from("plans").insert({
          id,
          name:       data.name,
          price:      data.price,
          interval:   data.interval,
          max_level:  data.max_level,
          categories: data.categories,
          features:   data.features,
          active:     data.active,
        });
        // Em modo Supabase NÃO caímos para o mock em caso de erro (ver useCreateVideo).
        if (error) throw error;
        return { id };
      }
      mockPlans.push({
        id, name: data.name, price: data.price, interval: data.interval,
        maxLevel: data.max_level, categories: data.categories,
        features: data.features, active: data.active, usersCount: 0,
      });
      return { id };
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin-plans"] }),
  });
}

export function useUpdatePlan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (data: {
      id: string; name: string; price: number; interval: "mensal" | "trimestral" | "anual";
      max_level: "Iniciante" | "Intermediário" | "Avançado";
      categories: string[]; features: string[]; active: boolean;
    }) => {
      if (!isMockMode()) {
        const { error } = await supabase.from("plans").update({
          name:       data.name,
          price:      data.price,
          interval:   data.interval,
          max_level:  data.max_level,
          categories: data.categories,
          features:   data.features,
          active:     data.active,
        }).eq("id", data.id);
        // Propaga o erro em vez de mascarar com o mock (ver useCreateVideo).
        if (error) throw error;
        return;
      }
      const plan = mockPlans.find((p) => p.id === data.id);
      if (plan) {
        plan.name = data.name; plan.price = data.price; plan.interval = data.interval;
        plan.maxLevel = data.max_level; plan.categories = data.categories;
        plan.features = data.features; plan.active = data.active;
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin-plans"] }),
  });
}

export function useTogglePlanActive() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ planId, active }: { planId: string; active: boolean }) => {
      if (!isMockMode()) {
        const { error } = await supabase.from("plans").update({ active }).eq("id", planId);
        // Propaga o erro em vez de mascarar com o mock (ver useCreateVideo).
        if (error) throw error;
        return;
      }
      const plan = mockPlans.find((p) => p.id === planId);
      if (plan) plan.active = active;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin-plans"] }),
  });
}

// ── Admin: dashboard KPIs ──────────────────────────────────────────────────

export function useAdminDashboard() {
  return useQuery({
    queryKey: ["admin-dashboard"],
    queryFn: async () => {
      if (!isMockMode()) {
        const [profilesRes, videosRes, paymentsRes] = await Promise.all([
          supabase.from("profiles").select("id, status"),
          supabase.from("videos").select("id"),
          supabase.from("payments").select("amount, status"),
        ]);
        const failure = profilesRes.error ?? videosRes.error ?? paymentsRes.error;
        if (failure) throw failure;
        const profiles = profilesRes.data ?? [];
        const payments = paymentsRes.data ?? [];
        return {
          totalUsers:      profiles.length,
          activeUsers:     profiles.filter((u) => u.status === "ativo").length,
          totalVideos:     (videosRes.data ?? []).length,
          pendingPayments: payments.filter((p) => p.status === "pendente").length,
          revenue:         payments.filter((p) => p.status === "pago").reduce((s, p) => s + Number(p.amount), 0),
        };
      }
      return {
        totalUsers:      mockUsers.length,
        activeUsers:     mockUsers.filter((u) => u.status === "ativo").length,
        totalVideos:     mockVideos.length,
        pendingPayments: mockPayments.filter((p) => p.status === "pendente").length,
        revenue:         mockPayments.filter((p) => p.status === "pago").reduce((s, p) => s + p.amount, 0),
      };
    },

  });
}

// ── Admin: instrutores ─────────────────────────────────────────────────────

export function useAdminInstructors() {
  return useQuery({
    queryKey: ["admin-instructors"],
    queryFn: async () => {
      if (!isMockMode()) {
        const { data, error } = await supabase.from("instructors").select("*");
        if (error) throw error;
        // O email de acesso fica no perfil, que só o admin lê: em `instructors`
        // ele seria visível a qualquer aluno logado.
        const userIds = (data ?? []).map((i) => i.user_id).filter((id): id is string => !!id);
        const emails = new Map<string, string>();
        if (userIds.length > 0) {
          const { data: profiles, error: profilesError } = await supabase
            .from("profiles").select("id, email").in("id", userIds);
          if (profilesError) throw profilesError;
          (profiles ?? []).forEach((p) => emails.set(p.id, p.email));
        }
        return (data ?? []).map((i) => ({
          id:         i.id,
          name:       i.name,
          avatar:     i.avatar_url ?? "",
          bio:        i.bio ?? "",
          hasLogin:   !!i.user_id,
          loginEmail: i.user_id ? emails.get(i.user_id) : undefined,
        }));
      }
      return mockInstructors.map((i) => ({
        id: i.id, name: i.name, avatar: i.avatar, bio: i.bio,
        hasLogin: !!i.loginEmail, loginEmail: i.loginEmail,
      }));
    },

  });
}

export function useCreateInstructor() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ name, bio, avatar, loginEmail, loginPassword }: {
      name: string; bio: string; avatar: string; loginEmail?: string; loginPassword?: string;
    }) => {
      if (!isMockMode()) {
        return callInstructorsFunction<{ id: string; existingAccount?: boolean }>({
          action: "save", name, bio, avatar, email: loginEmail, password: loginPassword,
        });
      }
      const id = `inst-${Date.now()}`;
      mockInstructors.push({ id, name, bio, avatar, loginEmail, loginPassword });
      return { id, existingAccount: false };
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-instructors"] });
      qc.invalidateQueries({ queryKey: ["instructors"] });
    },
  });
}

export function useUpdateInstructor() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, name, bio, avatar, loginEmail, loginPassword }: {
      id: string; name: string; bio: string; avatar: string; loginEmail?: string; loginPassword?: string;
    }) => {
      if (!isMockMode()) {
        return callInstructorsFunction<{ id: string; existingAccount?: boolean }>({
          action: "save", id, name, bio, avatar, email: loginEmail, password: loginPassword,
        });
      }
      const inst = mockInstructors.find((i) => i.id === id);
      if (inst) {
        inst.name = name; inst.bio = bio; inst.avatar = avatar;
        inst.loginEmail = loginEmail || undefined;
        inst.loginPassword = loginPassword || undefined;
      }
      return { id, existingAccount: false };
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-instructors"] });
      qc.invalidateQueries({ queryKey: ["instructors"] });
      // Dar acesso a um professor antigo troca o id dele nas aulas.
      qc.invalidateQueries({ queryKey: ["videos"] });
      qc.invalidateQueries({ queryKey: ["admin-videos"] });
    },
  });
}

/** O professor edita o próprio perfil no Studio. */
export function useUpdateOwnInstructor() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, name, bio, avatar }: { id: string; name: string; bio: string; avatar: string }) => {
      if (!isMockMode()) {
        await callInstructorsFunction({ action: "save-own", name, bio, avatar });
        return;
      }
      const inst = mockInstructors.find((i) => i.id === id);
      if (inst) { inst.name = name; inst.bio = bio; inst.avatar = avatar; }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-instructors"] });
      qc.invalidateQueries({ queryKey: ["instructors"] });
    },
  });
}

export function useUpdateInstructorAvatar() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, avatar }: { id: string; avatar: string }) => {
      if (!isMockMode()) {
        const { error } = await supabase.from("instructors").update({ avatar_url: avatar }).eq("id", id);
        if (error) throw error;
        return;
      }
      const inst = mockInstructors.find((i) => i.id === id);
      if (inst) inst.avatar = avatar;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-instructors"] });
      qc.invalidateQueries({ queryKey: ["instructors"] });
    },
  });
}

export function useDeleteInstructor() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, lessons, transferTo }: {
      id: string; lessons?: "delete" | "transfer"; transferTo?: string;
    }) => {
      if (!isMockMode()) {
        return callInstructorsFunction<{ keptAsStudent?: boolean }>({ action: "remove", id, lessons, transferTo });
      }
      for (let i = mockVideos.length - 1; i >= 0; i--) {
        if (mockVideos[i].instructorId !== id) continue;
        if (lessons === "transfer" && transferTo) mockVideos[i].instructorId = transferTo;
        else mockVideos.splice(i, 1);
      }
      const idx = mockInstructors.findIndex((i) => i.id === id);
      if (idx !== -1) mockInstructors.splice(idx, 1);
      return { keptAsStudent: false };
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-instructors"] });
      qc.invalidateQueries({ queryKey: ["instructors"] });
      qc.invalidateQueries({ queryKey: ["videos"] });
      qc.invalidateQueries({ queryKey: ["admin-videos"] });
    },
  });
}
