import { Router } from 'express';
import { checkRedisHealth } from '../config/redis.js';
import { checkSupabaseHealth, getProjectRefFromUrl } from '../config/supabase.js';
import { type AuthenticatedRequest, requireAuth } from '../middleware/auth.js';
import { getDbMetrics } from '../repositories/supabase.repository.js';
import { getLiveServerTelemetry } from '../services/room.service.js';

export const healthRouter = Router();

healthRouter.get('/health', async (_req, res) => {
  const [sbHealth, redisHealth] = await Promise.all([
    checkSupabaseHealth(),
    checkRedisHealth(),
  ]);
  res.json({
    ok: true,
    service: 'voxboard',
    supabaseProject: getProjectRefFromUrl(),
    supabaseConnected: sbHealth.connected,
    supabaseLatencyMs: sbHealth.latencyMs,
    redisConfigured: redisHealth.configured,
    redisConnected: redisHealth.connected,
    redisMode: redisHealth.mode,
    redisLatencyMs: redisHealth.latencyMs,
    realtimeEnabled: true,
    storageBucket: 'room-exports',
    timestamp: Date.now(),
  });
});

healthRouter.get('/system/status', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const [metrics, sbHealth, redisHealth] = await Promise.all([
      getDbMetrics(req.supabase!),
      checkSupabaseHealth(),
      checkRedisHealth(),
    ]);
    res.json({
      provider: 'supabase',
      projectRef: getProjectRefFromUrl(),
      supabaseConnected: sbHealth.connected,
      supabaseLatencyMs: sbHealth.latencyMs,
      redisConfigured: redisHealth.configured,
      redisConnected: redisHealth.connected,
      redisMode: redisHealth.mode,
      redisLatencyMs: redisHealth.latencyMs,
      nodeVersion: process.version,
      uptimeSec: Math.round(process.uptime()),
      ...getLiveServerTelemetry(),
      ...metrics,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load telemetry' });
  }
});
