export default {
  async fetch(request, env) {
    if (request.cf?.country !== 'CN') {
      return new Response('仅允许中国大陆地区访问', {
        status: 403,
        headers: { 'Content-Type': 'text/plain; charset=UTF-8' },
      });
    }

    const url = new URL(request.url);

    if (request.method === 'POST' && url.pathname === '/api/notify') {
      return handleNotify(request, env);
    }

    if (request.method === 'GET' && url.pathname === '/api/contact-phone') {
      return handleContactPhone(request, env);
    }

    if (request.method === 'POST' && url.pathname === '/api/report-caller-loc') {
      return handleReportCallerLoc(request, env);
    }

    if (request.method === 'GET' && url.pathname === '/api/location') {
      return handleLocation(request, env);
    }

    if (url.pathname === '/api/admin/status') {
      return handleAdminStatus(request, env);
    }

    if (request.method === 'POST' && url.pathname === '/api/admin/ticket-login') {
      return handleAdminTicketLogin(request, env);
    }

    if (request.method === 'POST' && url.pathname === '/api/admin/toggle') {
      return handleAdminToggle(request, env);
    }

    const isPaused = env.RATE_LIMIT_KV ? (await env.RATE_LIMIT_KV.get('system:paused')) === '1' : false;
    const hasTraccar = Boolean(env.TRACCAR_URL && env.TRACCAR_URL.trim());
    const carPlate = (env.CAR_PLATE || '').trim().slice(0, 16);
    const hasPhone = Boolean(env.OWNER_PHONE && env.OWNER_PHONE.trim());

    return new Response(
      renderHTML(isPaused, env.TURNSTILE_SITE_KEY || '', hasTraccar, carPlate, hasPhone),
      {
        headers: { 'Content-Type': 'text/html; charset=UTF-8' },
      }
    );
  },
};

async function handleContactPhone(request, env) {
  const phone = (env.OWNER_PHONE || '').replace(/[^\d+]/g, '');
  if (!/^\+?\d{5,20}$/.test(phone)) {
    return jsonResponse({ ok: false, error: '车主尚未配置有效的联系电话' }, 404);
  }

  const isPaused = env.RATE_LIMIT_KV
    ? (await env.RATE_LIMIT_KV.get('system:paused')) === '1'
    : false;
  const url = new URL(request.url);
  const token = url.searchParams.get('token');
  const exp = Number(url.searchParams.get('exp'));

  if (!isPaused) {
    if (!token || !exp || Date.now() > exp) {
      return jsonResponse({ ok: false, error: '请先成功发送挪车通知' }, 403);
    }
    const expectedToken = await signToken(exp, env.SIGN_SECRET);
    if (token !== expectedToken) {
      return jsonResponse({ ok: false, error: '无效的访问凭证' }, 403);
    }
  }

  return new Response(JSON.stringify({ ok: true, phone: `tel:${phone}` }), {
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json; charset=UTF-8',
    },
  });
}

function escapeHtmlServer(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function verifyAdmin(request, env) {
  if (!env.ADMIN_KEY) return false;
  const key = request.headers.get('x-admin-key') || '';
  return key === env.ADMIN_KEY;
}

async function verifyTurnstile(token, clientIP, env) {
  if (!env.TURNSTILE_SECRET_KEY) return true;
  if (!token) return false;

  try {
    const formData = new URLSearchParams();
    formData.append('secret', env.TURNSTILE_SECRET_KEY);
    formData.append('response', token);
    if (clientIP && clientIP !== 'unknown') {
      formData.append('remoteip', clientIP);
    }

    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: formData,
    });
    const outcome = await res.json();
    return Boolean(outcome.success);
  } catch (e) {
    return false;
  }
}

function serverWgs84ToGcj02(lng, lat) {
  const a = 6378245.0, ee = 0.00669342162296594323;
  if (lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271) return [lat, lng];
  const tLat = (x, y) => {
    let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
    ret += ((20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin((y / 3.0) * Math.PI)) * 2.0) / 3.0;
    ret += ((160.0 * Math.sin((y / 12.0) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30.0)) * 2.0) / 3.0;
    return ret;
  };
  const tLng = (x, y) => {
    let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
    ret += ((20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin((x / 3.0) * Math.PI)) * 2.0) / 3.0;
    ret += ((150.0 * Math.sin((x / 12.0) * Math.PI) + 300.0 * Math.sin((x / 30.0) * Math.PI)) * 2.0) / 3.0;
    return ret;
  };
  let dLat = tLat(lng - 105.0, lat - 35.0);
  let dLng = tLng(lng - 105.0, lat - 35.0);
  const radLat = (lat / 180.0) * Math.PI;
  let magic = 1 - ee * Math.sin(radLat) ** 2;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / (((a * (1 - ee)) / (magic * sqrtMagic)) * Math.PI);
  dLng = (dLng * 180.0) / ((a / sqrtMagic) * Math.cos(radLat) * Math.PI);
  return [lat + dLat, lng + dLng];
}

async function handleAdminStatus(request, env) {
  if (!verifyAdmin(request, env)) {
    return jsonResponse({ ok: false, error: '静态密钥错误或未配置 ADMIN_KEY' }, 401);
  }
  const hasKV = Boolean(env.RATE_LIMIT_KV);
  let isPaused = false;
  let lastCall = null;

  if (hasKV) {
    isPaused = (await env.RATE_LIMIT_KV.get('system:paused')) === '1';
    const rawLast = await env.RATE_LIMIT_KV.get('last_call:info');
    if (rawLast) {
      try {
        lastCall = JSON.parse(rawLast);
      } catch (e) {}
    }
  }

  return jsonResponse({ ok: true, paused: isPaused, hasKV, lastCall });
}

async function handleAdminTicketLogin(request, env) {
  try {
    const body = await request.json().catch(() => ({}));
    const { ticket, exp } = body;

    if (!ticket || !exp || Date.now() > Number(exp)) {
      return jsonResponse({ ok: false, error: '后台快捷登录链接已过期，请使用静态密钥进入' }, 403);
    }

    const expected = await signToken(`admin_ticket:${exp}`, env.SIGN_SECRET);
    if (ticket !== expected) {
      return jsonResponse({ ok: false, error: '无效的登录票据' }, 403);
    }

    if (env.RATE_LIMIT_KV) {
      const usedKey = `used_ticket:${ticket.slice(0, 16)}`;
      const alreadyUsed = await env.RATE_LIMIT_KV.get(usedKey);
      if (alreadyUsed) {
        return jsonResponse({ ok: false, error: '该快捷链接已使用过并自动失效' }, 403);
      }
      await env.RATE_LIMIT_KV.put(usedKey, '1', { expirationTtl: 900 });
    }

    const hasKV = Boolean(env.RATE_LIMIT_KV);
    let isPaused = false;
    let lastCall = null;

    if (hasKV) {
      isPaused = (await env.RATE_LIMIT_KV.get('system:paused')) === '1';
      const rawLast = await env.RATE_LIMIT_KV.get('last_call:info');
      if (rawLast) {
        try {
          lastCall = JSON.parse(rawLast);
        } catch (e) {}
      }
    }

    return jsonResponse({
      ok: true,
      adminKey: env.ADMIN_KEY || '',
      paused: isPaused,
      hasKV,
      lastCall,
    });
  } catch (e) {
    return jsonResponse({ ok: false, error: '票据验证异常' }, 500);
  }
}

async function handleAdminToggle(request, env) {
  if (!verifyAdmin(request, env)) {
    return jsonResponse({ ok: false, error: '静态密钥验证失败' }, 401);
  }
  if (!env.RATE_LIMIT_KV) {
    return jsonResponse({ ok: false, error: '未绑定 RATE_LIMIT_KV，无法保存开关状态' }, 500);
  }

  const body = await request.json().catch(() => ({}));
  const paused = Boolean(body.paused);

  if (paused) {
    await env.RATE_LIMIT_KV.put('system:paused', '1');
  } else {
    await env.RATE_LIMIT_KV.delete('system:paused');
  }

  return jsonResponse({ ok: true, paused });
}

async function handleNotify(request, env) {
  try {
    const body = await request.json().catch(() => ({}));
    const clientIP = request.headers.get('CF-Connecting-IP') || 'unknown';

    const isHuman = await verifyTurnstile(body.cfToken, clientIP, env);
    if (!isHuman) {
      return jsonResponse(
        { ok: false, error: '人机安全验证未通过或已过期，请刷新页面重试' },
        403
      );
    }

    if (env.RATE_LIMIT_KV) {
      const isPaused = (await env.RATE_LIMIT_KV.get('system:paused')) === '1';
      if (isPaused) {
        return jsonResponse(
          { ok: false, error: '车主当前已开启免打扰模式，暂不接收挪车呼叫' },
          403
        );
      }

      const ipKey = `ip:${clientIP}`;
      const ipLastTime = await env.RATE_LIMIT_KV.get(ipKey);
      if (ipLastTime) {
        const waitSec = Math.max(1, Math.ceil((60000 - (Date.now() - Number(ipLastTime))) / 1000));
        return jsonResponse(
          { ok: false, error: `您刚刚已发送过通知，请 ${waitSec} 秒后再试` },
          429
        );
      }

      const globalKey = 'global:notify_count';
      const globalCount = Number((await env.RATE_LIMIT_KV.get(globalKey)) || '0');
      if (globalCount >= 3) {
        return jsonResponse(
          { ok: false, error: '当前挪车提醒已达上限，车主正在赶来，请稍候' },
          429
        );
      }
    }

    const note = (body.note || '').trim().slice(0, 50);
    const lat = typeof body.lat === 'number' ? Number(body.lat.toFixed(6)) : null;
    const lng = typeof body.lng === 'number' ? Number(body.lng.toFixed(6)) : null;
    const carPlate = (env.CAR_PLATE || '').trim().slice(0, 16);
    const notifyTitle = carPlate ? `🚗 挪车提醒 · ${carPlate}` : '🚗 挪车提醒';

    const pageOrigin = new URL(request.url).origin;
    const ticketExp = Date.now() + 15 * 60 * 1000;
    const adminTicket = await signToken(`admin_ticket:${ticketExp}`, env.SIGN_SECRET);
    const oneTimeAdminUrl = `${pageOrigin}/?t=${adminTicket}&te=${ticketExp}`;

    let targetJumpUrl = oneTimeAdminUrl;
    let bodyText = note
      ? `留言：${note}\n💡 点击通知打开控制台（未获取到扫码人定位）`
      : '有人在车旁扫码请求挪车\n💡 点击通知打开控制台（未获取到扫码人定位）';

    if (lat !== null && lng !== null) {
      const [gcjLat, gcjLng] = serverWgs84ToGcj02(lng, lat);
      targetJumpUrl = `https://maps.apple.com/?daddr=${gcjLat.toFixed(6)},${gcjLng.toFixed(6)}&dirflg=w`;
      bodyText = note
        ? `留言：${note}\n📍 点击直达 Apple 地图导航 · 长按通知可复制后台链接`
        : '有人在车旁扫码请求挪车\n📍 点击直达 Apple 地图导航 · 长按通知可复制后台链接';
    }

    const barkRes = await fetch(env.BARK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({
        title: notifyTitle,
        body: bodyText,
        group: '挪车通知',
        level: 'timeSensitive',
        sound: 'alarm',
        call: 1,
        url: targetJumpUrl,
        copy: oneTimeAdminUrl,
      }),
    });
    const barkData = await barkRes.json();

    if (!barkRes.ok || barkData.code !== 200) {
      return jsonResponse({ ok: false, error: '推送服务响应异常，请稍后重试' }, 502);
    }

    const callId = crypto.randomUUID().slice(0, 8);

    if (env.RATE_LIMIT_KV) {
      await env.RATE_LIMIT_KV.put(`ip:${clientIP}`, String(Date.now()), { expirationTtl: 60 });

      const globalKey = 'global:notify_count';
      const globalCount = Number((await env.RATE_LIMIT_KV.get(globalKey)) || '0');
      await env.RATE_LIMIT_KV.put(globalKey, String(globalCount + 1), { expirationTtl: 600 });

      await env.RATE_LIMIT_KV.put(
        'last_call:info',
        JSON.stringify({
          callId,
          time: Date.now(),
          note: note || '（未填写留言）',
          ip: clientIP,
          lat,
          lng,
        }),
        { expirationTtl: 604800 }
      );
    }

    const exp = Date.now() + 10 * 60 * 1000;
    const token = await signToken(exp, env.SIGN_SECRET);
    const hasTraccar = Boolean(env.TRACCAR_URL && env.TRACCAR_URL.trim());

    return jsonResponse({ ok: true, token, exp, callId, hasTraccar });
  } catch (err) {
    return jsonResponse({ ok: false, error: '网络请求失败，请检查网络后重试' }, 500);
  }
}

async function handleReportCallerLoc(request, env) {
  if (!env.RATE_LIMIT_KV) return jsonResponse({ ok: false });
  try {
    const body = await request.json().catch(() => ({}));
    const { token, exp, callId, lat, lng } = body;

    if (!token || !exp || Date.now() > Number(exp)) {
      return jsonResponse({ ok: false }, 403);
    }
    const expectedToken = await signToken(Number(exp), env.SIGN_SECRET);
    if (token !== expectedToken) {
      return jsonResponse({ ok: false }, 403);
    }
    if (typeof lat !== 'number' || typeof lng !== 'number') {
      return jsonResponse({ ok: false }, 400);
    }

    const rawLast = await env.RATE_LIMIT_KV.get('last_call:info');
    if (rawLast) {
      const record = JSON.parse(rawLast);
      if (record.callId === callId) {
        record.lat = Number(lat.toFixed(6));
        record.lng = Number(lng.toFixed(6));
        await env.RATE_LIMIT_KV.put('last_call:info', JSON.stringify(record), {
          expirationTtl: 604800,
        });
      }
    }
    return jsonResponse({ ok: true });
  } catch (e) {
    return jsonResponse({ ok: false }, 500);
  }
}

async function handleLocation(request, env) {
  if (!env.TRACCAR_URL || !env.TRACCAR_URL.trim()) {
    return jsonResponse({ ok: true, disabled: true });
  }

  const url = new URL(request.url);
  const token = url.searchParams.get('token');
  const exp = Number(url.searchParams.get('exp'));

  if (!token || !exp || Date.now() > exp) {
    return jsonResponse(
      { ok: false, error: '查看权限已过期（超过10分钟），如需查看请重新通知车主' },
      403
    );
  }

  const expectedToken = await signToken(exp, env.SIGN_SECRET);
  if (token !== expectedToken) {
    return jsonResponse({ ok: false, error: '无效的访问凭证' }, 403);
  }

  try {
    const auth = btoa(`${env.TRACCAR_USER}:${env.TRACCAR_PASS}`);
    const deviceId = Number(env.TRACCAR_DEVICE_ID);

    const traccarRes = await fetch(`${env.TRACCAR_URL}/api/positions`, {
      headers: {
        Authorization: `Basic ${auth}`,
        Accept: 'application/json',
      },
    });

    if (!traccarRes.ok) {
      return jsonResponse({ ok: false, error: '无法连接车主定位服务' }, 502);
    }

    const positions = await traccarRes.json();
    const pos = positions.find((p) => p.deviceId === deviceId) || positions[0];

    if (!pos) {
      return jsonResponse({ ok: false, error: '暂未获取到车主位置信息' }, 404);
    }

    return jsonResponse({
      ok: true,
      lat: pos.latitude,
      lng: pos.longitude,
      fixTime: pos.fixTime,
      speed: pos.speed,
    });
  } catch (err) {
    return jsonResponse({ ok: false, error: '定位服务请求异常' }, 500);
  }
}

async function signToken(payload, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret || 'default-secret-key'),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(String(payload)));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
  });
}

function renderHTML(initialPaused, siteKey, hasTraccar, carPlate, hasPhone) {
  const safePlate = escapeHtmlServer(carPlate);
  const pureLen = carPlate.replace(/[·\-\s]/g, '').length;
  const plateClass = pureLen >= 8 ? 'plate-badge ev-green' : 'plate-badge';
  const plateHtml = safePlate
    ? `<div class="${plateClass}"><span class="plate-dot"></span><span>${safePlate}</span><span class="plate-dot"></span></div>`
    : '';

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <title>${safePlate ? safePlate + ' · ' : ''}临时停靠 · 车辆呼叫</title>
  ${hasTraccar ? '<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" /><script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>' : ''}
  ${siteKey ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" async defer></script>' : ''}
  <style>
    :root {
      --bg-base: #f5f5f7;
      --glass-bg: rgba(255, 255, 255, 0.72);
      --glass-border: rgba(255, 255, 255, 0.85);
      --glass-shadow: 0 20px 40px -15px rgba(0, 0, 0, 0.08), 0 0 1px 1px rgba(0, 0, 0, 0.04);
      --text-primary: #1d1d1f;
      --text-secondary: #86868b;
      --input-bg: rgba(118, 118, 128, 0.09);
      --input-focus-bg: rgba(255, 255, 255, 0.95);
      --accent: #0071e3;
      --accent-hover: #0077ed;
      --accent-glow: rgba(0, 113, 227, 0.28);
      --metric-bg: rgba(0, 113, 227, 0.06);
      --divider: rgba(0, 0, 0, 0.06);
      --map-filter: contrast(103%) saturate(108%);
      --map-canvas-bg: #eef0f3;
    }

    @media (prefers-color-scheme: dark) {
      :root {
        --bg-base: #000000;
        --glass-bg: rgba(28, 28, 30, 0.72);
        --glass-border: rgba(255, 255, 255, 0.12);
        --glass-shadow: 0 24px 48px -12px rgba(0, 0, 0, 0.65), 0 0 1px 1px rgba(255, 255, 255, 0.08);
        --text-primary: #f5f5f7;
        --text-secondary: #98989d;
        --input-bg: rgba(118, 118, 128, 0.22);
        --input-focus-bg: rgba(44, 44, 46, 0.9);
        --accent: #0a84ff;
        --accent-hover: #409cff;
        --accent-glow: rgba(10, 132, 255, 0.35);
        --metric-bg: rgba(10, 132, 255, 0.12);
        --divider: rgba(255, 255, 255, 0.08);
        --map-filter: invert(94%) hue-rotate(192deg) saturate(130%) brightness(90%) contrast(116%);
        --map-canvas-bg: #0b111e;
      }
    }

    * { box-sizing: border-box; margin: 0; padding: 0; -webkit-tap-highlight-color: transparent; }

    body {
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "PingFang SC", "Helvetica Neue", sans-serif;
      background-color: var(--bg-base);
      color: var(--text-primary);
      padding: max(20px, env(safe-area-inset-top)) 16px max(24px, env(safe-area-inset-bottom));
      display: flex; flex-direction: column; align-items: center; min-height: 100vh;
      position: relative; overflow-x: hidden;
      -webkit-font-smoothing: antialiased;
    }

    .ambient-glow {
      position: fixed; top: -120px; left: 50%; transform: translateX(-50%);
      width: 140vw; max-width: 680px; height: 380px; pointer-events: none; z-index: 0;
      background: radial-gradient(ellipse at 30% 30%, rgba(10, 132, 255, 0.22), transparent 60%),
                  radial-gradient(ellipse at 70% 40%, rgba(191, 90, 242, 0.18), transparent 60%),
                  radial-gradient(ellipse at 50% 70%, rgba(48, 209, 88, 0.12), transparent 60%);
      filter: blur(50px);
    }

    .container {
      width: 100%; max-width: 420px; position: relative; z-index: 1;
      display: flex; flex-direction: column; gap: 16px;
    }

    .pill-badge {
      align-self: center; display: inline-flex; align-items: center; gap: 6px;
      padding: 6px 14px; border-radius: 999px;
      background: var(--glass-bg); backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(20px);
      border: 0.5px solid var(--glass-border);
      font-size: 12px; font-weight: 500; color: var(--text-secondary);
      letter-spacing: 0.02em; cursor: pointer; user-select: none;
    }
    .pill-dot {
      width: 6px; height: 6px; border-radius: 50%; background: #30d158;
      box-shadow: 0 0 8px #30d158; transition: all 0.3s;
    }
    .pill-dot.paused { background: #ff9f0a; box-shadow: 0 0 8px #ff9f0a; }

    .plate-badge {
      display: inline-flex; align-items: center; justify-content: center; gap: 6px;
      margin: 0 auto 12px; padding: 5px 14px; border-radius: 10px;
      font-family: "SF Mono", ui-monospace, Menlo, Monaco, Consolas, monospace;
      font-size: 14px; font-weight: 700; letter-spacing: 0.08em;
      background: rgba(0, 113, 227, 0.1);
      border: 1px solid rgba(0, 113, 227, 0.28);
      color: var(--accent);
    }
    .plate-badge.ev-green {
      background: rgba(48, 209, 88, 0.12);
      border-color: rgba(48, 209, 88, 0.35);
      color: #248a3d;
    }
    @media (prefers-color-scheme: dark) {
      .plate-badge.ev-green { color: #30d158; }
    }
    .plate-dot {
      width: 5px; height: 5px; border-radius: 50%; background: currentColor; opacity: 0.75;
    }

    .admin-card {
      display: none;
      background: var(--glass-bg);
      backdrop-filter: blur(28px) saturate(180%);
      -webkit-backdrop-filter: blur(28px) saturate(180%);
      border: 0.5px solid rgba(10, 132, 255, 0.35);
      border-radius: 22px;
      padding: 18px 20px;
      box-shadow: var(--glass-shadow);
      animation: fadeSlideIn 0.3s ease forwards;
    }
    .admin-header {
      display: flex; justify-content: space-between; align-items: center;
      margin-bottom: 12px;
    }
    .admin-title {
      font-size: 14px; font-weight: 700; color: var(--accent);
      display: flex; align-items: center; gap: 6px;
    }
    .admin-actions { display: flex; gap: 10px; align-items: center; }
    .admin-btn-link {
      font-size: 12px; color: var(--accent); cursor: pointer; padding: 2px 4px;
    }
    .admin-close {
      font-size: 12px; color: var(--text-secondary); cursor: pointer; padding: 2px 4px;
    }
    .admin-auth-row { display: flex; gap: 8px; }
    .admin-auth-row input { margin-bottom: 0; padding: 10px 12px; font-size: 14px; }
    .admin-auth-btn {
      padding: 0 16px; border: none; border-radius: 12px;
      background: var(--accent); color: #fff; font-size: 13.5px; font-weight: 600;
      cursor: pointer; flex-shrink: 0;
    }
    .admin-body { display: none; flex-direction: column; gap: 14px; }
    .admin-control-row {
      display: flex; justify-content: space-between; align-items: center;
    }
    .admin-desc { font-size: 13.5px; font-weight: 600; }
    .admin-sub { font-size: 11.5px; color: var(--text-secondary); margin-top: 2px; }

    .last-call-box {
      background: var(--input-bg);
      border: 0.5px solid var(--divider);
      border-radius: 14px;
      padding: 12px 14px;
      font-size: 12.5px;
      line-height: 1.6;
    }
    .last-call-header {
      display: flex; justify-content: space-between; align-items: center;
      font-weight: 600; color: var(--text-primary); margin-bottom: 6px;
      padding-bottom: 6px; border-bottom: 0.5px solid var(--divider);
    }
    .last-call-row {
      display: flex; justify-content: space-between; gap: 8px;
      color: var(--text-secondary); margin-top: 3px;
    }
    .last-call-val {
      color: var(--text-primary); font-weight: 500; text-align: right; word-break: break-all;
    }
    .nav-link {
      display: inline-flex; align-items: center; gap: 4px;
      margin-top: 8px; padding: 5px 10px; border-radius: 8px;
      background: var(--metric-bg); color: var(--accent);
      text-decoration: none; font-size: 12px; font-weight: 600;
    }

    .ios-switch {
      position: relative; display: inline-block; width: 50px; height: 30px; flex-shrink: 0;
    }
    .ios-switch input { opacity: 0; width: 0; height: 0; }
    .ios-slider {
      position: absolute; cursor: pointer; top: 0; left: 0; right: 0; bottom: 0;
      background-color: rgba(120, 120, 128, 0.32); transition: .3s; border-radius: 30px;
    }
    .ios-slider:before {
      position: absolute; content: ""; height: 26px; width: 26px; left: 2px; bottom: 2px;
      background-color: white; transition: .3s cubic-bezier(0.22, 1, 0.36, 1);
      border-radius: 50%; box-shadow: 0 2px 5px rgba(0,0,0,0.2);
    }
    input:checked + .ios-slider { background-color: #30d158; }
    input:checked + .ios-slider:before { transform: translateX(20px); }

    .wx-banner {
      display: none; padding: 11px 14px; border-radius: 16px;
      background: rgba(255, 159, 10, 0.12);
      border: 0.5px solid rgba(255, 159, 10, 0.3);
      color: #ff9f0a; font-size: 12.5px; line-height: 1.5;
      backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px);
    }

    .glass-card {
      background: var(--glass-bg);
      backdrop-filter: blur(28px) saturate(180%);
      -webkit-backdrop-filter: blur(28px) saturate(180%);
      border: 0.5px solid var(--glass-border);
      border-radius: 26px;
      padding: 26px 22px;
      box-shadow: var(--glass-shadow);
    }

    .header-group { text-align: center; margin-bottom: 22px; display: flex; flex-direction: column; align-items: center; }
    .car-icon-wrap {
      width: 52px; height: 52px; margin: 0 auto 12px; border-radius: 16px;
      background: linear-gradient(135deg, rgba(10, 132, 255, 0.15), rgba(94, 92, 230, 0.15));
      border: 0.5px solid rgba(10, 132, 255, 0.25);
      display: flex; align-items: center; justify-content: center;
      color: var(--accent);
    }
    h1 { font-size: 24px; font-weight: 700; letter-spacing: -0.02em; margin-bottom: 6px; }
    .subtitle { font-size: 14px; color: var(--text-secondary); line-height: 1.45; }

    .paused-box {
      display: none; text-align: center; padding: 18px 14px; border-radius: 18px;
      background: rgba(255, 159, 10, 0.1); border: 0.5px solid rgba(255, 159, 10, 0.28);
      color: #ff9f0a; font-size: 14px; line-height: 1.6;
    }

    .quick-tags {
      display: flex; gap: 8px; overflow-x: auto; padding-bottom: 10px; margin-bottom: 4px;
      scrollbar-width: none;
    }
    .quick-tags::-webkit-scrollbar { display: none; }
    .tag-chip {
      flex-shrink: 0; padding: 6px 12px; border-radius: 999px;
      background: var(--input-bg); border: 0.5px solid var(--divider);
      color: var(--text-secondary); font-size: 12.5px; font-weight: 500;
      cursor: pointer; transition: all 0.2s ease;
    }
    .tag-chip:active { transform: scale(0.95); background: var(--accent); color: #fff; }

    .input-wrap { position: relative; margin-bottom: 14px; }
    input[type="text"], input[type="password"] {
      width: 100%; padding: 14px 16px; border-radius: 14px;
      border: 1px solid transparent; background: var(--input-bg);
      color: var(--text-primary); font-size: 15px; outline: none;
      transition: all 0.25s ease; -webkit-appearance: none;
    }
    input::placeholder { color: var(--text-secondary); opacity: 0.75; }
    input:focus {
      background: var(--input-focus-bg);
      border-color: var(--accent);
      box-shadow: 0 0 0 4px var(--accent-glow);
    }

    #turnstileBox {
      display: flex; justify-content: center; align-items: center;
      margin-bottom: 14px; min-height: 0; overflow: hidden; border-radius: 12px;
    }

    .primary-btn {
      width: 100%; padding: 15px 20px; border: none; border-radius: 15px;
      background: var(--accent); color: #fff;
      font-size: 16px; font-weight: 600; letter-spacing: -0.01em;
      cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 8px;
      box-shadow: 0 8px 20px -4px var(--accent-glow);
      transition: all 0.22s cubic-bezier(0.22, 1, 0.36, 1);
    }
    .primary-btn:hover { background: var(--accent-hover); }
    .primary-btn:active { transform: scale(0.97); }
    .primary-btn:disabled { opacity: 0.55; cursor: not-allowed; box-shadow: none; transform: none; }
    .contact-phone-btn {
      margin-top: 12px;
      background: var(--metric-bg);
      color: var(--accent);
      border: 1px solid rgba(0, 113, 227, 0.22);
      box-shadow: none;
    }
    .contact-phone-btn:hover { background: rgba(0, 113, 227, 0.12); }
    .contact-phone-btn.is-primary {
      background: var(--accent);
      color: #fff;
      border-color: transparent;
      box-shadow: 0 8px 20px -4px var(--accent-glow);
    }
    .contact-phone-btn.is-primary:hover { background: var(--accent-hover); }

    .status {
      margin-top: 14px; padding: 12px 14px; border-radius: 14px;
      font-size: 13.5px; line-height: 1.5; display: none;
      animation: fadeSlideIn 0.3s ease forwards;
    }
    .status.success {
      display: flex; align-items: flex-start; gap: 8px;
      background: rgba(48, 209, 88, 0.12); color: #28cd41;
      border: 0.5px solid rgba(48, 209, 88, 0.3);
    }
    .status.error {
      display: flex; align-items: flex-start; gap: 8px;
      background: rgba(255, 69, 58, 0.12); color: #ff453a;
      border: 0.5px solid rgba(255, 69, 58, 0.3);
    }

    #mapSection {
      display: none; padding: 18px;
      animation: fadeSlideIn 0.4s cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }
    .telemetry-bar {
      display: flex; justify-content: space-between; align-items: center;
      background: var(--metric-bg); border: 0.5px solid var(--divider);
      padding: 14px 16px; border-radius: 18px; margin-bottom: 12px;
    }
    .telemetry-label {
      font-size: 11.5px; font-weight: 500; color: var(--text-secondary);
      text-transform: uppercase; letter-spacing: 0.04em;
    }
    .dist-val {
      font-size: 24px; font-weight: 700; letter-spacing: -0.03em;
      color: var(--accent); margin: 2px 0; font-variant-numeric: tabular-nums;
    }
    .sub-metric { font-size: 12px; color: var(--text-secondary); }
    .countdown-pill {
      padding: 6px 11px; border-radius: 10px;
      background: var(--glass-bg); border: 0.5px solid var(--divider);
      font-size: 13px; font-weight: 600; color: var(--text-primary);
      font-variant-numeric: tabular-nums;
    }

    .wx-loc-warn {
      display: none; font-size: 12px; color: #ff9f0a;
      background: rgba(255, 159, 10, 0.12); border: 0.5px solid rgba(255, 159, 10, 0.25);
      padding: 9px 12px; border-radius: 12px; margin-bottom: 12px; line-height: 1.45;
    }

    .map-frame {
      position: relative; width: 100%; height: 295px;
      border-radius: 18px; overflow: hidden;
      background: var(--map-canvas-bg);
      border: 0.5px solid var(--divider);
      box-shadow: inset 0 0 24px rgba(0, 0, 0, 0.16);
    }
    #map { width: 100%; height: 100%; z-index: 1; background: var(--map-canvas-bg); }
    #map.vector-mode .leaflet-tile-pane { filter: var(--map-filter); }
    #map.satellite-mode .leaflet-tile-pane { filter: contrast(106%) saturate(110%); }
    .leaflet-control-attribution { display: none !important; }

    .map-layer-toggle {
      position: absolute; top: 10px; right: 10px; z-index: 500;
      padding: 6px 11px; border-radius: 10px;
      background: rgba(15, 23, 42, 0.72);
      backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
      border: 0.5px solid rgba(255, 255, 255, 0.22);
      color: #f5f5f7;
      font-size: 11.5px; font-weight: 600; letter-spacing: 0.02em;
      cursor: pointer; user-select: none;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.28);
      transition: transform 0.15s ease, background 0.2s ease;
    }
    .map-layer-toggle:active { transform: scale(0.94); }

    .cyber-route-line {
      stroke-dasharray: 8, 8;
      animation: routeFlow 1.2s linear infinite;
      filter: drop-shadow(0 0 5px rgba(10, 132, 255, 0.75));
    }
    @keyframes routeFlow {
      to { stroke-dashoffset: -16; }
    }

    .route-hud-badge {
      display: inline-flex; align-items: center; justify-content: center;
      padding: 4px 10px; border-radius: 999px;
      background: rgba(12, 18, 30, 0.85);
      backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px);
      border: 0.5px solid rgba(56, 189, 248, 0.55);
      color: #38bdf8;
      font-family: "SF Mono", ui-monospace, Menlo, monospace;
      font-size: 11px; font-weight: 700; white-space: nowrap;
      box-shadow: 0 6px 16px rgba(0, 0, 0, 0.4);
      transform: translate(-50%, -50%);
    }

    .legend-bar {
      display: flex; justify-content: center; gap: 18px;
      margin-top: 12px; font-size: 12px; color: var(--text-secondary);
    }
    .legend-item { display: inline-flex; align-items: center; gap: 6px; }
    .dot-blue { width: 8px; height: 8px; border-radius: 50%; background: #0a84ff; }
    .dot-red { width: 8px; height: 8px; border-radius: 50%; background: #ff3b30; }

    .radar-marker { position: relative; width: 26px; height: 26px; }
    .radar-core {
      position: absolute; top: 7px; left: 7px; width: 12px; height: 12px;
      border-radius: 50%; border: 2.5px solid #fff;
      box-shadow: 0 2px 8px rgba(0,0,0,0.45); z-index: 2;
    }
    .radar-wave {
      position: absolute; top: 0; left: 0; width: 26px; height: 26px;
      border-radius: 50%; opacity: 0.65;
      animation: radarPulse 2.2s infinite cubic-bezier(0.215, 0.61, 0.355, 1);
    }
    .radar-owner .radar-core { background: #ff3b30; }
    .radar-owner .radar-wave { background: #ff3b30; }
    .radar-user .radar-core { background: #0a84ff; }
    .radar-user .radar-wave { background: #0a84ff; }

    @keyframes radarPulse {
      0% { transform: scale(0.5); opacity: 0.85; }
      100% { transform: scale(2.5); opacity: 0; }
    }
    @keyframes fadeSlideIn {
      from { opacity: 0; transform: translateY(10px); }
      to { opacity: 1; transform: translateY(0); }
    }
    .footer-credit {
      text-align: center;
      margin-top: 6px;
      font-size: 12px;
      color: var(--text-secondary);
      opacity: 0.72;
    }
    .footer-credit a {
      color: inherit;
      text-decoration: none;
      border-bottom: 0.5px dashed currentColor;
      transition: opacity 0.2s, color 0.2s;
    }
    .footer-credit a:hover {
      opacity: 1;
      color: var(--accent);
    }
  </style>
</head>
<body>
  <div class="ambient-glow"></div>

  <div class="container">
    <div class="pill-badge" id="statusPill" onclick="handleSecretTap()">
      <span class="pill-dot" id="pillDot"></span>
      <span id="pillText">实时直连车主终端</span>
    </div>

    <div class="admin-card" id="adminCard">
      <div class="admin-header">
        <span class="admin-title">🛡️ 车主防骚扰控制台</span>
        <div class="admin-actions">
          <span class="admin-btn-link" id="adminRefreshBtn" style="display:none;" onclick="unlockAdmin()">刷新记录</span>
          <span class="admin-close" onclick="closeAdmin()">收起</span>
        </div>
      </div>

      <div class="admin-auth-row" id="adminAuthRow">
        <input type="password" id="adminKeyInput" placeholder="输入静态管理密钥" />
        <button class="admin-auth-btn" onclick="unlockAdmin()">验证进入</button>
      </div>

      <div class="admin-body" id="adminBody">
        <div class="admin-control-row">
          <div>
            <div class="admin-desc" id="adminSwitchLabel">允许扫码一键呼叫</div>
            <div class="admin-sub" id="adminSwitchSub">关闭后将拦截所有通知推送</div>
          </div>
          <label class="ios-switch">
            <input type="checkbox" id="notifyEnableSwitch" onchange="toggleNotifySwitch(this.checked)" />
            <span class="ios-slider"></span>
          </label>
        </div>

        <div class="last-call-box" id="lastCallBox">
          <div class="last-call-header">
            <span>📋 最近一次挪车呼叫</span>
            <span id="lastCallAgo" style="font-size:11px;color:var(--text-secondary);">暂无记录</span>
          </div>
          <div id="lastCallContent" style="color:var(--text-secondary);">尚未收到过扫码呼叫记录</div>
        </div>
      </div>
    </div>

    <div id="wxBanner" class="wx-banner">
      微信内浏览提示：点击呼叫后请允许「地理位置」授权。若未显示定位，可点击右上角 <b>···</b> 选择在默认浏览器中打开。
    </div>

    <div class="glass-card">
      <div class="header-group">
        <div class="car-icon-wrap">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2"/>
            <circle cx="7" cy="17" r="2"/>
            <path d="M9 17h6"/>
            <circle cx="17" cy="17" r="2"/>
          </svg>
        </div>
        ${plateHtml}
        <h1>临时停靠 · 实在抱歉</h1>
        <p class="subtitle" id="mainSubtitle">点击下方按钮将立即穿透静音向车主发送强提醒</p>
      </div>

      <div id="pausedBox" class="paused-box">
        🔕 <b>车主当前已开启免打扰模式</b><br/>
        车辆当前暂不接收呼叫。如有紧急情况，可拨打车主电话。
      </div>

      <div id="callerArea">
        <div class="quick-tags">
          <span class="tag-chip" onclick="fillNote('挡住出口了，麻烦挪一下')">挡住出口了</span>
          <span class="tag-chip" onclick="fillNote('我要出车，请尽快过来')">我要出车</span>
          <span class="tag-chip" onclick="fillNote('车位被占，请让一下')">车位被占</span>
           <span class="tag-chip" onclick="fillNote('帽子叔叔来贴条了，快来挪车！！')">交警贴条</span>
        </div>

        <div class="input-wrap">
          <input type="text" id="noteInput" placeholder="补充留言（可选）" maxlength="50" />
        </div>

        <div id="turnstileBox"></div>

        <button class="primary-btn" id="notifyBtn" onclick="sendNotify()">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/>
            <path d="M13.73 21a2 2 0 0 1-3.46 0"/>
          </svg>
          <span id="btnText">一键呼叫车主挪车</span>
        </button>

        <div id="statusBox" class="status"></div>
      </div>

      <button class="primary-btn contact-phone-btn" id="contactPhoneBtn" onclick="callOwner()" style="display:none;">
        📞 拨打车主电话
      </button>
    </div>

    <div class="glass-card" id="mapSection">
      <div class="telemetry-bar" id="telemetryBar">
        <div>
          <div class="telemetry-label" id="telemetryTitle">车主距您直线距离</div>
          <div class="dist-val" id="distanceText">定位同步中...</div>
          <div class="sub-metric" id="fixTimeText">正在连接卫星坐标...</div>
        </div>
        <div class="countdown-pill" id="countdownText">10:00</div>
      </div>

      <div id="wxLocWarn" class="wx-loc-warn"></div>

      <div id="mapContainerWrap">
        <div class="map-frame">
          <button type="button" class="map-layer-toggle" id="layerToggleBtn" onclick="toggleMapLayer()">🛰️ 卫星实景</button>
          <div id="map" class="vector-mode"></div>
        </div>

        <div class="legend-bar">
          <span class="legend-item"><span class="dot-blue"></span>您的位置</span>
          <span class="legend-item"><span class="dot-red"></span>车主实时位置（10s刷新）</span>
        </div>
      </div>
    </div>

    <footer class="footer-credit">
      Powered by <a href="https://github.com/WildboarG/mvcar" target="_blank" rel="noopener">@WildboarG</a>
    </footer>
  </div>

  <script>
    const SITE_KEY = '${siteKey}';
    const HAS_TRACCAR = ${hasTraccar ? 'true' : 'false'};
    const HAS_PHONE = ${hasPhone ? 'true' : 'false'};
    let cfWidgetId = null;
    let cfToken = '';

    window.addEventListener('load', () => {
      if (SITE_KEY && window.turnstile) {
        const isDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
        cfWidgetId = turnstile.render('#turnstileBox', {
          sitekey: SITE_KEY,
          theme: isDark ? 'dark' : 'light',
          size: 'flexible',
          callback: (token) => { cfToken = token; },
          'expired-callback': () => { cfToken = ''; },
          'error-callback': () => { cfToken = ''; },
        });
      }
    });

    function resetTurnstile() {
      if (SITE_KEY && window.turnstile && cfWidgetId !== null) {
        cfToken = '';
        turnstile.reset(cfWidgetId);
      }
    }

    let systemPaused = ${initialPaused ? 'true' : 'false'};
    let notifySucceeded = false;
    let savedAdminKey = localStorage.getItem('car_admin_key') || '';
    let secretTapCount = 0;
    let secretTapTimer = null;

    let authToken = '';
    let expireTime = 0;
    let currentCallId = '';
    let locReported = false;
    let pollTimer = null;
    let clockTimer = null;
    let cooldownTimer = null;
    let geoWatchId = null;

    let map = null;
    let vectorLayer = null;
    let satelliteLayer = null;
    let isSatellite = false;
    let userMarker = null;
    let ownerMarker = null;
    let connectLine = null;
    let midHudMarker = null;
    let userCoords = null;
    let rawUserWgs84 = null;
    let ownerCoords = null;

    function escapeHtml(str) {
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function applySystemState(paused) {
      systemPaused = paused;
      const dot = document.getElementById('pillDot');
      const pillText = document.getElementById('pillText');
      const callerArea = document.getElementById('callerArea');
      const pausedBox = document.getElementById('pausedBox');
      const phoneButton = document.getElementById('contactPhoneBtn');
      const sw = document.getElementById('notifyEnableSwitch');
      const swLabel = document.getElementById('adminSwitchLabel');
      phoneButton.classList.toggle('is-primary', paused);

      if (paused) {
        dot.classList.add('paused');
        pillText.textContent = '车主已开启免打扰';
        callerArea.style.display = 'none';
        pausedBox.style.display = 'block';
        phoneButton.style.display = HAS_PHONE ? 'flex' : 'none';
        sw.checked = false;
        swLabel.textContent = '呼叫通道：已关闭（防骚扰中）';
      } else {
        dot.classList.remove('paused');
        pillText.textContent = '实时直连车主终端';
        callerArea.style.display = 'block';
        pausedBox.style.display = 'none';
        phoneButton.style.display = HAS_PHONE && notifySucceeded ? 'flex' : 'none';
        sw.checked = true;
        swLabel.textContent = '呼叫通道：已开启（正常接收）';
      }
    }

    applySystemState(systemPaused);

    async function callOwner() {
      const params = new URLSearchParams();
      if (authToken && expireTime) {
        params.set('token', authToken);
        params.set('exp', String(expireTime));
      }

      try {
        const res = await fetch(\`/api/contact-phone?\${params.toString()}\`);
        const data = await res.json();
        if (!res.ok || !data.ok) {
          alert(data.error || '暂时无法联系车主');
          return;
        }
        window.location.href = data.phone;
      } catch (e) {
        alert('获取车主电话失败，请检查网络后重试');
      }
    }

    function renderLastCall(lastCall) {
      const agoEl = document.getElementById('lastCallAgo');
      const contentEl = document.getElementById('lastCallContent');
      if (!lastCall) {
        agoEl.textContent = '暂无记录';
        contentEl.textContent = '尚未收到过扫码呼叫记录';
        return;
      }

      const d = new Date(lastCall.time);
      const timeStr = d.toLocaleString('zh-CN', {
        month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
      });
      const diffMin = Math.max(0, Math.floor((Date.now() - lastCall.time) / 60000));
      agoEl.textContent = diffMin < 1 ? '刚刚' : (diffMin < 60 ? \`\${diffMin}分钟前\` : \`\${Math.floor(diffMin / 60)}小时前\`);

      let locHtml = '<span style="color:var(--text-secondary);">扫码人未授权定位</span>';
      if (typeof lastCall.lat === 'number' && typeof lastCall.lng === 'number') {
        const gcj = wgs84ToGcj02(lastCall.lng, lastCall.lat);
        const appleMapUrl = \`https://maps.apple.com/?daddr=\${gcj[0].toFixed(6)},\${gcj[1].toFixed(6)}&dirflg=w\`;
        locHtml = \`
          <div>\${lastCall.lat.toFixed(5)}, \${lastCall.lng.toFixed(5)}</div>
          <a class="nav-link" href="\${appleMapUrl}" target="_blank" rel="noopener">📍 用 Apple 地图步行前往 ↗</a>
        \`;
      }

      contentEl.innerHTML = \`
        <div class="last-call-row"><span>呼叫时间</span><span class="last-call-val">\${timeStr}</span></div>
        <div class="last-call-row"><span>留言内容</span><span class="last-call-val">\${escapeHtml(lastCall.note)}</span></div>
        <div class="last-call-row"><span>来源 IP</span><span class="last-call-val">\${escapeHtml(lastCall.ip)}</span></div>
        <div class="last-call-row" style="align-items:flex-start;"><span>扫码定位</span><div class="last-call-val">\${locHtml}</div></div>
      \`;
    }

    const urlParams = new URLSearchParams(window.location.search);
    const urlAdminKey = urlParams.get('admin');
    const urlTicket = urlParams.get('t');
    const urlTicketExp = urlParams.get('te');

    if (urlAdminKey || (urlTicket && urlTicketExp)) {
      window.history.replaceState({}, '', window.location.pathname);
      document.getElementById('adminCard').style.display = 'block';

      if (urlAdminKey) {
        savedAdminKey = urlAdminKey;
        document.getElementById('adminKeyInput').value = urlAdminKey;
        unlockAdmin();
      } else {
        unlockAdminByTicket(urlTicket, urlTicketExp);
      }
    }

    async function unlockAdminByTicket(ticket, exp) {
      try {
        const res = await fetch('/api/admin/ticket-login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ticket, exp }),
        });
        const data = await res.json();
        if (data.ok) {
          savedAdminKey = data.adminKey;
          localStorage.setItem('car_admin_key', data.adminKey);
          document.getElementById('adminAuthRow').style.display = 'none';
          document.getElementById('adminBody').style.display = 'flex';
          document.getElementById('adminRefreshBtn').style.display = 'inline';
          applySystemState(data.paused);
          renderLastCall(data.lastCall);
        } else {
          document.getElementById('adminKeyInput').placeholder = data.error || '票据已失效，请输入静态密钥';
        }
      } catch (e) {
        console.error(e);
      }
    }

    function handleSecretTap() {
      secretTapCount++;
      clearTimeout(secretTapTimer);
      secretTapTimer = setTimeout(() => { secretTapCount = 0; }, 1500);
      if (secretTapCount >= 5) {
        secretTapCount = 0;
        document.getElementById('adminCard').style.display = 'block';
        if (savedAdminKey) {
          document.getElementById('adminKeyInput').value = savedAdminKey;
          unlockAdmin();
        }
      }
    }

    function closeAdmin() {
      document.getElementById('adminCard').style.display = 'none';
    }

    async function unlockAdmin() {
      const key = document.getElementById('adminKeyInput').value.trim();
      if (!key) return;
      try {
        const res = await fetch('/api/admin/status', {
          headers: { 'x-admin-key': key },
        });
        const data = await res.json();
        if (data.ok) {
          savedAdminKey = key;
          localStorage.setItem('car_admin_key', key);
          document.getElementById('adminAuthRow').style.display = 'none';
          document.getElementById('adminBody').style.display = 'flex';
          document.getElementById('adminRefreshBtn').style.display = 'inline';
          applySystemState(data.paused);
          renderLastCall(data.lastCall);
          if (!data.hasKV) {
            document.getElementById('adminSwitchSub').textContent = '⚠️ 未绑定 RATE_LIMIT_KV，无法保存状态';
          }
        } else {
          alert(data.error || '密钥错误');
          localStorage.removeItem('car_admin_key');
        }
      } catch (e) {
        alert('验证请求失败');
      }
    }

    async function toggleNotifySwitch(enabled) {
      const wantPaused = !enabled;
      try {
        const res = await fetch('/api/admin/toggle', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-admin-key': savedAdminKey,
          },
          body: JSON.stringify({ paused: wantPaused }),
        });
        const data = await res.json();
        if (data.ok) {
          applySystemState(data.paused);
        } else {
          alert(data.error || '切换失败');
          document.getElementById('notifyEnableSwitch').checked = !enabled;
        }
      } catch (e) {
        alert('网络错误，切换失败');
        document.getElementById('notifyEnableSwitch').checked = !enabled;
      }
    }

    const isWeChat = /MicroMessenger/i.test(navigator.userAgent);
    if (isWeChat) {
      document.getElementById('wxBanner').style.display = 'block';
    }

    function fillNote(text) {
      const input = document.getElementById('noteInput');
      input.value = text;
      input.focus();
    }

    function wgs84ToGcj02(lng, lat) {
      const a = 6378245.0, ee = 0.00669342162296594323;
      if (lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271) return [lat, lng];
      let dLat = transformLat(lng - 105.0, lat - 35.0);
      let dLng = transformLng(lng - 105.0, lat - 35.0);
      const radLat = (lat / 180.0) * Math.PI;
      let magic = Math.sin(radLat);
      magic = 1 - ee * magic * magic;
      const sqrtMagic = Math.sqrt(magic);
      dLat = (dLat * 180.0) / (((a * (1 - ee)) / (magic * sqrtMagic)) * Math.PI);
      dLng = (dLng * 180.0) / ((a / sqrtMagic) * Math.cos(radLat) * Math.PI);
      return [lat + dLat, lng + dLng];
    }
    function transformLat(x, y) {
      let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
      ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
      ret += ((20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin((y / 3.0) * Math.PI)) * 2.0) / 3.0;
      ret += ((160.0 * Math.sin((y / 12.0) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30.0)) * 2.0) / 3.0;
      return ret;
    }
    function transformLng(x, y) {
      let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
      ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
      ret += ((20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin((x / 3.0) * Math.PI)) * 2.0) / 3.0;
      ret += ((150.0 * Math.sin((x / 12.0) * Math.PI) + 300.0 * Math.sin((x / 30.0) * Math.PI)) * 2.0) / 3.0;
      return ret;
    }

    function calcDistance(lat1, lon1, lat2, lon2) {
      const R = 6371000;
      const dLat = ((lat2 - lat1) * Math.PI) / 180;
      const dLon = ((lon2 - lon1) * Math.PI) / 180;
      const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos((lat1 * Math.PI) / 180) *
          Math.cos((lat2 * Math.PI) / 180) *
          Math.sin(dLon / 2) *
          Math.sin(dLon / 2);
      return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    function formatRelativeTime(isoStr) {
      if (!isoStr) return '车主坐标已同步';
      const diffSec = Math.max(0, Math.floor((Date.now() - new Date(isoStr).getTime()) / 1000));
      if (diffSec < 30) return '车主位置：刚刚更新';
      if (diffSec < 60) return \`车主位置：\${diffSec} 秒前更新\`;
      const diffMin = Math.floor(diffSec / 60);
      if (diffMin < 60) return \`车主位置：\${diffMin} 分钟前更新\`;
      return '车主位置：较早前更新';
    }

    function createRadarIcon(type) {
      return L.divIcon({
        className: '',
        html: \`<div class="radar-marker radar-\${type}"><div class="radar-wave"></div><div class="radar-core"></div></div>\`,
        iconSize: [26, 26],
        iconAnchor: [13, 13],
      });
    }

    function syncCallerLocationToServer() {
      if (locReported || !rawUserWgs84 || !authToken || !currentCallId) return;
      locReported = true;
      fetch('/api/report-caller-loc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: authToken,
          exp: expireTime,
          callId: currentCallId,
          lat: rawUserWgs84.lat,
          lng: rawUserWgs84.lng,
        }),
      }).catch(() => { locReported = false; });
    }

    function requestUserLocation() {
      const warnEl = document.getElementById('wxLocWarn');

      if (!window.isSecureContext) {
        warnEl.innerHTML = '当前未使用 HTTPS 协议，浏览器已拦截定位权限，请通过 HTTPS 域名访问。';
        warnEl.style.display = 'block';
        return;
      }

      if (!navigator.geolocation) {
        warnEl.innerHTML = '当前浏览器不支持地理定位功能。';
        warnEl.style.display = 'block';
        return;
      }

      const onSuccess = (pos) => {
        rawUserWgs84 = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        userCoords = wgs84ToGcj02(pos.coords.longitude, pos.coords.latitude);
        warnEl.style.display = 'none';
        if (HAS_TRACCAR) {
          refreshMapMarkersAndView();
        } else {
          document.getElementById('fixTimeText').textContent = '已向车主附带您的位置坐标，请稍候';
        }
        syncCallerLocationToServer();
      };

      const onError = (err) => {
        if (!userCoords) {
          let reason = '未知原因';
          if (err.code === 1) reason = '未获得定位授权（请检查浏览器或微信定位权限）';
          else if (err.code === 2) reason = '当前环境无法获取定位信号';
          else if (err.code === 3) reason = '获取定位超时';

          if (HAS_TRACCAR) {
            document.getElementById('distanceText').textContent = '仅显示车主';
            warnEl.innerHTML = \`未获取到您的位置（\${reason}），地图当前仅追踪<b>车主红点</b>。\`;
          } else {
            warnEl.innerHTML = \`未获取到您的位置（\${reason}），已向车主发送纯文字提醒。\`;
          }
          warnEl.style.display = 'block';
        }
      };

      navigator.geolocation.getCurrentPosition(onSuccess, onError, {
        enableHighAccuracy: false,
        timeout: 4000,
        maximumAge: 30000,
      });

      if (geoWatchId !== null) navigator.geolocation.clearWatch(geoWatchId);
      geoWatchId = navigator.geolocation.watchPosition(
        onSuccess,
        () => {},
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 }
      );
    }

    function getQuickCoordsBeforeNotify(maxWaitMs = 1500) {
      if (rawUserWgs84) return Promise.resolve(rawUserWgs84);
      if (!navigator.geolocation || !window.isSecureContext) return Promise.resolve(null);

      return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(rawUserWgs84), maxWaitMs);
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            clearTimeout(timer);
            rawUserWgs84 = { lat: pos.coords.latitude, lng: pos.coords.longitude };
            userCoords = wgs84ToGcj02(pos.coords.longitude, pos.coords.latitude);
            resolve(rawUserWgs84);
          },
          () => {
            clearTimeout(timer);
            resolve(null);
          },
          { enableHighAccuracy: false, timeout: maxWaitMs, maximumAge: 30000 }
        );
      });
    }

    function startButtonCooldown(seconds) {
      const btn = document.getElementById('notifyBtn');
      const btnText = document.getElementById('btnText');
      if (cooldownTimer) clearInterval(cooldownTimer);
      let left = seconds;
      btn.disabled = true;
      btnText.textContent = \`已呼叫车主（\${left}s 后可重发）\`;
      cooldownTimer = setInterval(() => {
        left--;
        if (left <= 0) {
          clearInterval(cooldownTimer);
          btn.disabled = false;
          btnText.textContent = '再次呼叫车主挪车';
        } else {
          btnText.textContent = \`已呼叫车主（\${left}s 后可重发）\`;
        }
      }, 1000);
    }

    async function sendNotify() {
      const btn = document.getElementById('notifyBtn');
      const btnText = document.getElementById('btnText');
      const statusBox = document.getElementById('statusBox');
      const note = document.getElementById('noteInput').value;

      if (SITE_KEY && !cfToken) {
        statusBox.innerHTML = '<span>!</span><span>安全环境检测尚未完成，请稍候 1 秒后再点击呼叫。</span>';
        statusBox.className = 'status error';
        return;
      }

      locReported = false;
      requestUserLocation();

      btn.disabled = true;
      btnText.textContent = '正在获取位置并呼叫...';
      statusBox.className = 'status';

      const coords = await getQuickCoordsBeforeNotify(1500);
      const currentCfToken = cfToken;

      try {
        const res = await fetch('/api/notify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            note,
            lat: coords ? coords.lat : null,
            lng: coords ? coords.lng : null,
            cfToken: currentCfToken,
          }),
        });
        const data = await res.json();

        if (data.ok) {
          statusBox.innerHTML = HAS_TRACCAR
            ? '<span>✓</span><span>通知已成功送达车主终端，已为您解锁 10 分钟实时位置追踪。</span>'
            : '<span>✓</span><span>通知已成功送达车主终端，车主正在赶来，请稍候。</span>';
          statusBox.className = 'status success';
          startButtonCooldown(60);

          authToken = data.token;
          expireTime = data.exp;
          currentCallId = data.callId || '';
          notifySucceeded = true;
          applySystemState(systemPaused);
          syncCallerLocationToServer();
          startTracking();
        } else {
          statusBox.innerHTML = \`<span>!</span><span>\${data.error || '发送失败'}</span>\`;
          statusBox.className = 'status error';
          btn.disabled = false;
          btnText.textContent = '一键呼叫车主挪车';
        }
      } catch (e) {
        statusBox.innerHTML = \`<span>!</span><span>网络请求异常：\${e.message}</span>\`;
        statusBox.className = 'status error';
        btn.disabled = false;
        btnText.textContent = '重新呼叫车主挪车';
      } finally {
        resetTurnstile();
      }
    }

    function initMap() {
      if (map || !HAS_TRACCAR) return;
      map = L.map('map', { zoomControl: false }).setView([39.9042, 116.4074], 15);

      vectorLayer = L.tileLayer(
        'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}',
        { subdomains: ['1', '2', '3', '4'], maxZoom: 18 }
      );

      satelliteLayer = L.tileLayer(
        'https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}',
        { subdomains: ['1', '2', '3', '4'], maxZoom: 18 }
      );

      vectorLayer.addTo(map);
    }

    function toggleMapLayer() {
      if (!map || !vectorLayer || !satelliteLayer) return;
      isSatellite = !isSatellite;
      const mapEl = document.getElementById('map');
      const btn = document.getElementById('layerToggleBtn');
      if (isSatellite) {
        map.removeLayer(vectorLayer);
        satelliteLayer.addTo(map);
        mapEl.className = 'satellite-mode';
        btn.textContent = '🗺️ 标准路网';
      } else {
        map.removeLayer(satelliteLayer);
        vectorLayer.addTo(map);
        mapEl.className = 'vector-mode';
        btn.textContent = '🛰️ 卫星实景';
      }
    }

    function startTracking() {
      document.getElementById('mapSection').style.display = 'block';

      if (clockTimer) clearInterval(clockTimer);
      clockTimer = setInterval(() => {
        const left = expireTime - Date.now();
        if (left <= 0) {
          if (pollTimer) clearInterval(pollTimer);
          clearInterval(clockTimer);
          document.getElementById('countdownText').textContent = '已结束';
          document.getElementById('distanceText').textContent = HAS_TRACCAR ? '追踪窗口已关闭' : '等待窗口已结束';
          return;
        }
        const m = String(Math.floor(left / 60000)).padStart(2, '0');
        const s = String(Math.floor((left % 60000) / 1000)).padStart(2, '0');
        document.getElementById('countdownText').textContent = \`\${m}:\${s}\`;
      }, 1000);

      if (!HAS_TRACCAR) {
        document.getElementById('mapContainerWrap').style.display = 'none';
        document.getElementById('telemetryBar').style.marginBottom = '0';
        document.getElementById('telemetryTitle').textContent = '当前呼叫状态';
        document.getElementById('distanceText').textContent = '已通知车主赶来';
        document.getElementById('fixTimeText').textContent = rawUserWgs84
          ? '已向车主附带您的位置坐标，请稍候'
          : '已向车主发送强提醒，请稍候';
        return;
      }

      document.getElementById('mapContainerWrap').style.display = 'block';
      initMap();
      setTimeout(() => {
        map.invalidateSize();
        refreshMapMarkersAndView();
      }, 150);

      if (pollTimer) clearInterval(pollTimer);
      fetchOwnerLocation();
      pollTimer = setInterval(fetchOwnerLocation, 10000);
    }

    function refreshMapMarkersAndView() {
      if (!map || !HAS_TRACCAR) return;

      if (userCoords) {
        if (!userMarker) {
          userMarker = L.marker(userCoords, { icon: createRadarIcon('user') }).addTo(map);
        } else {
          userMarker.setLatLng(userCoords);
        }
      }

      if (ownerCoords) {
        if (!ownerMarker) {
          ownerMarker = L.marker(ownerCoords, { icon: createRadarIcon('owner') }).addTo(map);
        } else {
          ownerMarker.setLatLng(ownerCoords);
        }
      }

      if (userCoords && ownerCoords) {
        const dist = Math.round(calcDistance(userCoords[0], userCoords[1], ownerCoords[0], ownerCoords[1]));
        const distLabel = dist >= 1000 ? (dist / 1000).toFixed(2) + ' km' : dist + ' m';
        document.getElementById('distanceText').textContent = distLabel;

        const linePoints = [ownerCoords, userCoords];
        if (!connectLine) {
          connectLine = L.polyline(linePoints, {
            color: '#38bdf8',
            weight: 3.2,
            opacity: 0.9,
            className: 'cyber-route-line',
          }).addTo(map);
        } else {
          connectLine.setLatLngs(linePoints);
        }

        const midLat = (userCoords[0] + ownerCoords[0]) / 2;
        const midLng = (userCoords[1] + ownerCoords[1]) / 2;
        const hudIcon = L.divIcon({
          className: '',
          html: \`<div class="route-hud-badge">\${distLabel}</div>\`,
          iconSize: [0, 0],
        });
        if (!midHudMarker) {
          midHudMarker = L.marker([midLat, midLng], { icon: hudIcon, interactive: false }).addTo(map);
        } else {
          midHudMarker.setLatLng([midLat, midLng]);
          midHudMarker.setIcon(hudIcon);
        }

        const bounds = L.latLngBounds([userCoords, ownerCoords]);
        map.fitBounds(bounds, { padding: [55, 55], maxZoom: 17 });
      } else if (ownerCoords) {
        document.getElementById('distanceText').textContent = '已锁定车主';
        map.setView(ownerCoords, 16);
      } else if (userCoords) {
        map.setView(userCoords, 16);
      }
    }

    async function fetchOwnerLocation() {
      if (Date.now() > expireTime || !HAS_TRACCAR) return;
      try {
        const res = await fetch(\`/api/location?token=\${authToken}&exp=\${expireTime}\`);
        const data = await res.json();
        if (data.disabled) return;
        if (!data.ok) {
          document.getElementById('distanceText').textContent = data.error;
          return;
        }
        ownerCoords = wgs84ToGcj02(data.lng, data.lat);
        document.getElementById('fixTimeText').textContent = formatRelativeTime(data.fixTime);
        refreshMapMarkersAndView();
      } catch (e) {
        console.error(e);
      }
    }
  </script>
</body>
</html>`;
}