import { Router } from 'express';
import { type AuthenticatedRequest, requireAuth } from '../middleware/auth.js';
import { getUserProfile, upsertUserProfile } from '../repositories/supabase.repository.js';
import { cacheGetJson, cacheSetJson, profileCacheKey } from '../services/redisCache.service.js';

export const authRouter = Router();

interface CachedUserProfile {
  id: string;
  email: string;
  name: string;
  defaultMicDeviceId: string;
  joinMuted: boolean;
  pushToTalk: boolean;
  createdAt: number;
}

authRouter.get('/me', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const authUser = req.authUser!;
    const key = profileCacheKey(authUser.userId);
    const cached = await cacheGetJson<CachedUserProfile>(key);
    if (cached) {
      res.json({ user: cached });
      return;
    }

    let profile = await getUserProfile(req.supabase!, authUser.userId);
    if (!profile) {
      profile = await upsertUserProfile(req.supabase!, {
        id: authUser.userId,
        email: authUser.email,
        display_name: authUser.name,
      });
    }
    const userPayload: CachedUserProfile = {
      id: profile.id,
      email: profile.email,
      name: profile.display_name,
      defaultMicDeviceId: profile.default_mic_device_id,
      joinMuted: profile.join_muted,
      pushToTalk: profile.push_to_talk,
      createdAt: new Date(profile.created_at).getTime(),
    };
    void cacheSetJson(key, userPayload, 120);
    res.json({ user: userPayload });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load profile' });
  }
});

authRouter.patch('/profile', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const authUser = req.authUser!;
    const { displayName, defaultMicDeviceId, joinMuted, pushToTalk } = req.body ?? {};
    const existing = await getUserProfile(req.supabase!, authUser.userId);
    const updated = await upsertUserProfile(req.supabase!, {
      id: authUser.userId,
      email: authUser.email,
      display_name:
        typeof displayName === 'string' && displayName.trim()
          ? displayName.trim().slice(0, 80)
          : existing?.display_name || authUser.name,
      default_mic_device_id:
        typeof defaultMicDeviceId === 'string' ? defaultMicDeviceId : undefined,
      join_muted: typeof joinMuted === 'boolean' ? joinMuted : undefined,
      push_to_talk: typeof pushToTalk === 'boolean' ? pushToTalk : undefined,
    });
    const userPayload: CachedUserProfile = {
      id: updated.id,
      email: updated.email,
      name: updated.display_name,
      defaultMicDeviceId: updated.default_mic_device_id,
      joinMuted: updated.join_muted,
      pushToTalk: updated.push_to_talk,
      createdAt: new Date(updated.created_at).getTime(),
    };
    void cacheSetJson(profileCacheKey(authUser.userId), userPayload, 120);
    res.json({ user: userPayload });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update profile' });
  }
});
