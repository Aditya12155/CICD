import ngrok from "@ngrok/ngrok";

// Keep references so we can close tunnels on cleanup.
const activeTunnels = new Map(); // jobId -> listener

export async function openTunnel(jobId, port) {
  const listener = await ngrok.forward({
    addr: port,
    authtoken_from_env: true, // reads NGROK_AUTHTOKEN
  });
  activeTunnels.set(jobId, listener);
  return listener.url(); // e.g. https://abcd1234.ngrok-free.app
}

export async function closeTunnel(jobId) {
  const listener = activeTunnels.get(jobId);
  if (listener) {
    await listener.close().catch(() => {});
    activeTunnels.delete(jobId);
  }
}
