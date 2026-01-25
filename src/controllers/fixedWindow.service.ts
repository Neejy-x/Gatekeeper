const client = require('../config/redisClient')

const FIXED_WINDOW_LUA = `
local current = redis.call("INCR", KEYS[1])

if current == 1 then
    redis.call("EXPIRE", KEYS[1], ARGV[1])
end

return current
`

const COOL_DOWN_LEVELS = [
  { violations: 1, seconds: 60 },
  { violations: 2, seconds: 240 },
  { violations: 3, seconds: 800 },
  { violations: 4, seconds: 4200 },
];

export const fixedWindowService = async (
    clientId: string,
    windowSize: number,
    maxRequest: number
) => {

    const blockedKey = `GK:BLOCKED:${clientId}`

    // 1) Check if client is blocked
    const blocked = await client.exists(blockedKey)
    if (blocked) {
        return {
            allowed: false,
            remaining: 0,
            retryAfter: await client.ttl(blockedKey)
        }
    }

    // 2) Rate limit window logic
    const WINDOW_SIZE_SECONDS = 60 * windowSize
    const windowStart = Math.floor(Date.now() / 1000 / WINDOW_SIZE_SECONDS) * WINDOW_SIZE_SECONDS
    const redisKey = `GK:FW:{${clientId}}:${windowStart}`

    const count = await client.eval(
        FIXED_WINDOW_LUA,
        1,
        redisKey,
        WINDOW_SIZE_SECONDS
    )

    // 3) Allowed
    if (count <= maxRequest) {
        return {
            allowed: true,
            remaining: Math.max(0, maxRequest - count),
            resetAt: (windowStart + WINDOW_SIZE_SECONDS) * 1000
        }
    }

    // 4) Violations + Cooldown
    const violationKey = `GK:VIOLATIONS:{${clientId}}`
    const violations = await client.incr(violationKey)

    // Ensure violations count resets over time
    if (violations === 1) {
        await client.expire(violationKey, 3600) // 1 hour window for violations
    }

    const COOL_DOWN_LEVEL = COOL_DOWN_LEVELS.find(level => level.violations === violations)

    if (COOL_DOWN_LEVEL) {
        await client.set(blockedKey, "1", "EX", COOL_DOWN_LEVEL.seconds)
    }

    return {
        allowed: false,
        remaining: 0,
        retryAfter: COOL_DOWN_LEVEL ? COOL_DOWN_LEVEL.seconds : 0
    }
}
