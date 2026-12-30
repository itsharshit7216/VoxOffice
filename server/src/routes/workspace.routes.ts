import crypto from 'node:crypto';
import { Router } from 'express';
import { env } from '../config/env.js';
import { type AuthenticatedRequest, requireAuth } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import { cacheGetJson, cacheSetJson, translationCacheKey } from '../services/redisCache.service.js';
import {
  deletePreset,
  insertPreset,
  listContactsForUser,
  listFilesForUser,
  listHistoryForUser,
  listPresetsForUser,
} from '../repositories/supabase.repository.js';

export const workspaceRouter = Router();

workspaceRouter.get('/files', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const files = await listFilesForUser(req.supabase!, req.authUser!.userId);
    res.json({ files });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load files' });
  }
});

workspaceRouter.get('/history', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const history = await listHistoryForUser(req.supabase!, req.authUser!.userId);
    res.json({ history });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load history' });
  }
});

workspaceRouter.get('/contacts', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const contacts = await listContactsForUser(req.supabase!, req.authUser!.userId);
    res.json({ contacts });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load contacts' });
  }
});

workspaceRouter.get('/presets', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const presets = await listPresetsForUser(req.supabase!, req.authUser!.userId);
    res.json({ presets });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load presets' });
  }
});

workspaceRouter.post('/presets', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const { name, initialWorkspace, policies } = req.body ?? {};
    if (!name || typeof name !== 'string' || !name.trim()) {
      res.status(400).json({ error: 'Preset name is required.' });
      return;
    }
    const preset = {
      id: `pre-${crypto.randomUUID().slice(0, 10)}`,
      authUserId: req.authUser!.userId,
      name: name.trim().slice(0, 80),
      initialWorkspace: (initialWorkspace === 'doc' ? 'doc' : 'slides') as 'slides' | 'doc',
      policies: {
        waitingRoomEnabled: Boolean(policies?.waitingRoomEnabled),
        isLocked: Boolean(policies?.isLocked),
        allowSelfUnmute:
          policies?.allowSelfUnmute !== undefined ? Boolean(policies.allowSelfUnmute) : true,
        docLocked: Boolean(policies?.docLocked),
        slidesLocked: Boolean(policies?.slidesLocked),
        lockFreeRoam: Boolean(policies?.lockFreeRoam),
        priorityAudioDucking:
          policies?.priorityAudioDucking !== undefined
            ? Boolean(policies.priorityAudioDucking)
            : true,
      },
      createdAt: Date.now(),
    };
    await insertPreset(req.supabase!, preset);
    res.status(201).json({ preset });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save preset' });
  }
});

workspaceRouter.delete('/presets/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    await deletePreset(req.supabase!, String(req.params.id), req.authUser!.userId);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete preset' });
  }
});

const translateLimiter = createRateLimiter({
  name: 'translate-api',
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: env.RATE_LIMIT_HEAVY_MAX,
});

workspaceRouter.post('/translate', translateLimiter, requireAuth, async (req: AuthenticatedRequest, res) => {
  const { text, sourceLang, targetLang } = (req.body ?? {}) as {
    text?: unknown;
    sourceLang?: unknown;
    targetLang?: unknown;
  };
  const cleanText = typeof text === 'string' ? text.trim().slice(0, 500) : '';
  const srcRaw = String(sourceLang ?? 'en').split('-')[0].trim().toLowerCase();
  const dstRaw = String(targetLang ?? 'en').split('-')[0].trim().toLowerCase();
  const src = /^[a-z]{2,3}$/.test(srcRaw) ? srcRaw : 'en';
  const dst = /^[a-z]{2,3}$/.test(dstRaw) ? dstRaw : 'en';

  if (!cleanText) {
    res.status(400).json({ error: 'Text is required.' });
    return;
  }
  if (src === dst) {
    res.json({ translatedText: cleanText, sourceLang: src, targetLang: dst, fallback: false });
    return;
  }

  const trKey = translationCacheKey(src, dst, cleanText);
  const cached = await cacheGetJson<{ translatedText: string }>(trKey);
  if (cached?.translatedText) {
    res.json({
      translatedText: cached.translatedText,
      sourceLang: src,
      targetLang: dst,
      fallback: false,
      cached: true,
    });
    return;
  }

  try {
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(
      cleanText
    )}&langpair=${encodeURIComponent(`${src}|${dst}`)}`;
    const upstream = await fetch(url, { signal: AbortSignal.timeout(3000) });
    if (upstream.ok) {
      const data = (await upstream.json()) as {
        responseData?: { translatedText?: string };
      };
      const translated = data?.responseData?.translatedText?.trim();
      if (translated) {
        void cacheSetJson(trKey, { translatedText: translated }, 86_400);
        res.json({ translatedText: translated, sourceLang: src, targetLang: dst, fallback: false });
        return;
      }
    }
  } catch {
    // Offline or upstream timeout -> graceful fallback below
  }

  res.json({
    translatedText: `[${dst.toUpperCase()}] ${cleanText}`,
    sourceLang: src,
    targetLang: dst,
    fallback: true,
  });
});
