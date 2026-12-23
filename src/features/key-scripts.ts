// Each script compares the entry with what was read and writes in one atomic step. The text is
// constant: keys and values are only ever passed as arguments. None of them creates a key or an
// entry that is gone, and none touches the expiry of the key.
// A refused command does not undo earlier writes, so a script that needs a second command first runs
// it where it changes nothing: an ACL then stops the script before it has written.

// HSET clears the expiry of a field, so it is read first and restored. Servers without per-field
// expiry reject HPEXPIRETIME as an unknown command and have nothing to restore.
export const hashSet = `local old = redis.call('HGET', KEYS[1], ARGV[1])
if not old then return 'missing' end
if old ~= ARGV[2] then return 'changed' end
local expiry = redis.pcall('HPEXPIRETIME', KEYS[1], 'FIELDS', '1', ARGV[1])
if expiry.err and not string.find(string.lower(expiry.err), 'unknown') then return expiry end
local function expire()
  if not expiry.err and expiry[1] > 0 then
    redis.call('HPEXPIREAT', KEYS[1], expiry[1], 'FIELDS', '1', ARGV[1])
  end
end
expire()
redis.call('HSET', KEYS[1], ARGV[1], ARGV[3])
expire()
return 'ok'`

export const hashDelete = `local old = redis.call('HGET', KEYS[1], ARGV[1])
if not old then return 'missing' end
if old ~= ARGV[2] then return 'changed' end
redis.call('HDEL', KEYS[1], ARGV[1])
return 'ok'`

// ARGV: index, length, element, previous element, next element. Lists have no element identity,
// so the neighbors and the length are compared too, in case the indexes have shifted.
const listCheck = `local i = tonumber(ARGV[1])
local length = redis.call('LLEN', KEYS[1])
if length == 0 then return 'missing' end
if length ~= tonumber(ARGV[2]) or redis.call('LINDEX', KEYS[1], i) ~= ARGV[3]
  or (i > 0 and redis.call('LINDEX', KEYS[1], i - 1) ~= ARGV[4])
  or (i < length - 1 and redis.call('LINDEX', KEYS[1], i + 1) ~= ARGV[5]) then
  return 'changed'
end`

export const listSet = `${listCheck}
redis.call('LSET', KEYS[1], i, ARGV[6])
return 'ok'`

// ARGV[6] is a random marker: LREM removes by value, and no other element equals it.
export const listDelete = `${listCheck}
redis.call('LREM', KEYS[1], 1, ARGV[6])
redis.call('LSET', KEYS[1], i, ARGV[6])
redis.call('LREM', KEYS[1], 1, ARGV[6])
return 'ok'`

// The new member is added first: removing the only member would delete the key and its expiry.
export const setReplace = `if redis.call('SISMEMBER', KEYS[1], ARGV[1]) == 0 then return 'missing' end
if redis.call('SISMEMBER', KEYS[1], ARGV[2]) == 1 then return 'exists' end
redis.call('SREM', KEYS[1], ARGV[2])
redis.call('SADD', KEYS[1], ARGV[2])
redis.call('SREM', KEYS[1], ARGV[1])
return 'ok'`

// Scores are compared as numbers, so that inf and exponent notation match.
const scoreCheck = `local score = redis.call('ZSCORE', KEYS[1], ARGV[1])
if not score then return 'missing' end
if tonumber(score) ~= tonumber(ARGV[2]) then return 'changed' end`

// ARGV: member, score as read, new member, new score.
export const zsetSet = `${scoreCheck}
if ARGV[3] ~= ARGV[1] then
  if redis.call('ZSCORE', KEYS[1], ARGV[3]) then return 'exists' end
  redis.call('ZREM', KEYS[1], ARGV[3])
end
redis.call('ZADD', KEYS[1], ARGV[4], ARGV[3])
if ARGV[3] ~= ARGV[1] then redis.call('ZREM', KEYS[1], ARGV[1]) end
return 'ok'`

export const zsetDelete = `${scoreCheck}
redis.call('ZREM', KEYS[1], ARGV[1])
return 'ok'`

// The scripts that add an entry refuse a missing key, which a plain command would create without an
// expiry, and an entry that is already there, which it would overwrite.
const keyCheck = `if redis.call('EXISTS', KEYS[1]) == 0 then return 'missing' end`

// ARGV: field, value.
export const hashAdd = `${keyCheck}
if redis.call('HEXISTS', KEYS[1], ARGV[1]) == 1 then return 'exists' end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
return 'ok'`

export const setAdd = `${keyCheck}
if redis.call('SISMEMBER', KEYS[1], ARGV[1]) == 1 then return 'exists' end
redis.call('SADD', KEYS[1], ARGV[1])
return 'ok'`

// ARGV: member, score. NaN is the only number that differs from itself.
export const zsetAdd = `${keyCheck}
local score = tonumber(ARGV[2])
if not score or score ~= score then return 'score' end
if redis.call('ZSCORE', KEYS[1], ARGV[1]) then return 'exists' end
redis.call('ZADD', KEYS[1], ARGV[2], ARGV[1])
return 'ok'`
