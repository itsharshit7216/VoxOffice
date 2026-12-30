import crypto from 'node:crypto';
import { getRedisCommandClient, redisKey } from '../config/redis.js';

export interface WsTicketRecord {
  roomToken: string;
  authToken: string;
  authUserId: string;
  expiresAt: number;
}

const TICKET_TTL_SECONDS = 60;
const localTickets = new Map<string, WsTicketRecord>();

const pruneTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of localTickets.entries()) {
    if (entry.expiresAt <= now) {
      localTickets.delete(key);
    }
  }
}, 30_000);
pruneTimer.unref?.();

const GETDEL_LUA = `
local val = redis.call("GET", KEYS[1])
if val then
  redis.call("DEL", KEYS[1])
end
return val
`;

function hashTicket(ticket: string): string {
  return crypto.createHash('sha256').update(ticket).digest('hex');
}

export async function mintWsTicket(input: {
  roomToken: string;
  authToken: string;
  authUserId: string;
}): Promise<{ ticket: string; expiresIn: number }> {
  const ticket = crypto.randomBytes(32).toString('base64url');
  const ticketHash = hashTicket(ticket);
  const record: WsTicketRecord = {
    roomToken: input.roomToken,
    authToken: input.authToken,
    authUserId: input.authUserId,
    expiresAt: Date.now() + TICKET_TTL_SECONDS * 1000,
  };

  const redis = getRedisCommandClient();
  if (redis) {
    try {
      await redis.set(
        redisKey(`ws-ticket:${ticketHash}`),
        JSON.stringify(record),
        'EX',
        TICKET_TTL_SECONDS
      );
      return { ticket, expiresIn: TICKET_TTL_SECONDS };
    } catch {
      // Fallback to local memory store
    }
  }

  localTickets.set(ticketHash, record);
  return { ticket, expiresIn: TICKET_TTL_SECONDS };
}

export async function consumeWsTicket(ticket: string): Promise<WsTicketRecord | null> {
  const clean = ticket.trim();
  if (!clean || clean.length < 20 || clean.length > 128) return null;
  const ticketHash = hashTicket(clean);

  const redis = getRedisCommandClient();
  if (redis) {
    try {
      const raw = (await redis.eval(
        GETDEL_LUA,
        1,
        redisKey(`ws-ticket:${ticketHash}`)
      )) as string | null;
      if (raw) {
        const parsed = JSON.parse(raw) as WsTicketRecord;
        if (parsed.expiresAt > Date.now()) return parsed;
        return null;
      }
    } catch {
      // Fallback to local store check
    }
  }

  const local = localTickets.get(ticketHash);
  if (!local) return null;
  localTickets.delete(ticketHash);
  if (local.expiresAt <= Date.now()) return null;
  return local;
}
