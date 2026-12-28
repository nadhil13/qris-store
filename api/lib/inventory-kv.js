// Bound concurrent Redis REST requests within one Node process. Redis still owns all state transitions.
const MAX_ACTIVE = 32;
const MAX_WAITING = 1024;
const waiting = [];
let active = 0;

export async function inventoryCommand(kv, command) {
  const deadline = Date.now() + 7000;
  if (active < MAX_ACTIVE) active++;
  else {
    if (waiting.length >= MAX_WAITING) throw Error('Inventory queue full');
    await new Promise(resolve => waiting.push(resolve));
  }
  try {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw Error('Inventory queue timeout');
    const response = await fetch(kv.url.replace(/\/$/, ''), {
      method:'POST',
      headers:{Authorization: 'Bearer ' + kv.token, 'Content-Type':'application/json'},
      signal:AbortSignal.timeout(Math.min(4000,remaining)),
      body:JSON.stringify(command)
    });
    if (!response.ok) throw Error('Inventory storage unavailable');
    return await response.json();
  } finally {
    if (waiting.length) waiting.shift()();
    else active--;
  }
}
