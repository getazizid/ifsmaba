const notification = 'event: change\ndata: {}\n\n';

export function createLiveUpdates() {
  const clients = new Map();

  function subscribe(req, res) {
    const { role, id } = req.session.user;
    res.set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no'
    });
    res.flushHeaders();
    res.write('retry: 5000\n\n');
    clients.set(res, { role, id });

    const heartbeat = setInterval(() => {
      if (res.writableNeedDrain) res.end();
      else res.write(': keepalive\n\n');
    }, 20_000);
    heartbeat.unref();
    const expires = setTimeout(() => res.end(), 5 * 60_000);
    expires.unref();
    res.once('close', () => {
      clearInterval(heartbeat);
      clearTimeout(expires);
      clients.delete(res);
    });
  }

  function publish(studentId) {
    for (const [res, user] of clients) {
      if (studentId != null && user.role === 'student' && user.id !== studentId) continue;
      if (res.writableEnded || res.destroyed) continue;
      if (res.writableNeedDrain) res.end();
      else res.write(notification);
    }
  }

  function close() {
    for (const res of clients.keys()) res.end();
  }

  return { subscribe, publish, close };
}
