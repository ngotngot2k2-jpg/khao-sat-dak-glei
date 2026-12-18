/**
 * Cloudflare Worker Backend — Khảo sát Hướng nghiệp 3 Khối (Trường PTDTNT THPT Đăk Glei)
 * Đồng bộ hoàn toàn giữa trang học sinh (/) và trang quản trị (/admin) qua Cloudflare KV (binding: SURVEY_KV).
 */

const CONFIG_KEY = 'survey_config_v1';
const SUBMISSIONS_KEY = 'survey_submissions_v1';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Secret',
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...CORS_HEADERS,
    },
  });
}

function checkAdminAuth(request, env) {
  const expected = (env.ADMIN_SECRET || '').trim();
  if (!expected) return true; // Chưa đặt mật khẩu -> cho phép lưu trực tiếp
  const provided = (request.headers.get('X-Admin-Secret') || '').trim();
  return provided === expected;
}

async function getSubmissions(kv) {
  const raw = await kv.get(SUBMISSIONS_KEY, 'json');
  return Array.isArray(raw) ? raw : [];
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    // ==================== API: /api/config ====================
    if (pathname === '/api/config') {
      if (!env.SURVEY_KV) {
        return jsonResponse({
          status: 'error',
          message: 'Chưa gắn kho lưu trữ KV (binding tên SURVEY_KV) trong Settings → Bindings của Worker.',
        }, 500);
      }

      if (request.method === 'GET') {
        const config = await env.SURVEY_KV.get(CONFIG_KEY, 'json');
        return jsonResponse({ status: 'ok', config: config || null });
      }

      if (request.method === 'PUT' || request.method === 'POST') {
        if (!checkAdminAuth(request, env)) {
          return jsonResponse({ status: 'error', message: 'Sai mã bảo mật quản trị (ADMIN_SECRET).' }, 401);
        }
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonResponse({ status: 'error', message: 'Dữ liệu JSON không hợp lệ.' }, 400);
        }
        const config = body && body.config ? body.config : body;
        if (!config || typeof config !== 'object') {
          return jsonResponse({ status: 'error', message: 'Thiếu đối tượng cấu hình config.' }, 400);
        }
        const updatedAt = new Date().toISOString();
        config.updatedAt = updatedAt;
        await env.SURVEY_KV.put(CONFIG_KEY, JSON.stringify(config));
        return jsonResponse({ status: 'ok', updatedAt });
      }

      return jsonResponse({ status: 'error', message: 'Method not allowed' }, 405);
    }

    // ==================== API: /api/submissions ====================
    if (pathname === '/api/submissions') {
      if (!env.SURVEY_KV) {
        return jsonResponse({
          status: 'error',
          message: 'Chưa gắn kho lưu trữ KV (binding tên SURVEY_KV) trong Settings → Bindings của Worker.',
        }, 500);
      }

      if (request.method === 'GET') {
        const submissions = await getSubmissions(env.SURVEY_KV);
        return jsonResponse({ status: 'ok', submissions });
      }

      if (request.method === 'POST') {
        let item;
        try {
          item = await request.json();
        } catch {
          return jsonResponse({ status: 'error', message: 'Dữ liệu JSON không hợp lệ.' }, 400);
        }
        if (!item || typeof item !== 'object') {
          return jsonResponse({ status: 'error', message: 'Thiếu dữ liệu phiếu khảo sát.' }, 400);
        }
        if (!item.id) {
          item.id = `dg_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
        }
        if (!item.timestamp) {
          item.timestamp = new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
        }

        const submissions = await getSubmissions(env.SURVEY_KV);
        submissions.unshift(item);
        await env.SURVEY_KV.put(SUBMISSIONS_KEY, JSON.stringify(submissions));
        return jsonResponse({ status: 'ok', id: item.id });
      }

      if (request.method === 'PUT') {
        if (!checkAdminAuth(request, env)) {
          return jsonResponse({ status: 'error', message: 'Sai mã bảo mật quản trị (ADMIN_SECRET).' }, 401);
        }
        const id = url.searchParams.get('id');
        if (!id) return jsonResponse({ status: 'error', message: 'Thiếu tham số id.' }, 400);

        let updates;
        try {
          updates = await request.json();
        } catch {
          return jsonResponse({ status: 'error', message: 'Dữ liệu JSON không hợp lệ.' }, 400);
        }

        const submissions = await getSubmissions(env.SURVEY_KV);
        const idx = submissions.findIndex((s) => s && s.id === id);
        if (idx === -1) return jsonResponse({ status: 'error', message: 'Không tìm thấy phiếu.' }, 404);

        submissions[idx] = { ...submissions[idx], ...updates, id };
        await env.SURVEY_KV.put(SUBMISSIONS_KEY, JSON.stringify(submissions));
        return jsonResponse({ status: 'ok', submission: submissions[idx] });
      }

      if (request.method === 'DELETE') {
        if (!checkAdminAuth(request, env)) {
          return jsonResponse({ status: 'error', message: 'Sai mã bảo mật quản trị (ADMIN_SECRET).' }, 401);
        }
        const id = url.searchParams.get('id');
        if (!id) return jsonResponse({ status: 'error', message: 'Thiếu tham số id.' }, 400);

        const submissions = await getSubmissions(env.SURVEY_KV);
        const nextList = submissions.filter((s) => s && s.id !== id);
        await env.SURVEY_KV.put(SUBMISSIONS_KEY, JSON.stringify(nextList));
        return jsonResponse({ status: 'ok' });
      }

      return jsonResponse({ status: 'error', message: 'Method not allowed' }, 405);
    }

    // ==================== STATIC ROUTES (/ và /admin) ====================
    if (env.ASSETS) {
      if (pathname === '/admin' || pathname === '/admin/') {
        const adminReq = new Request(new URL('/admin.html', request.url), request);
        return env.ASSETS.fetch(adminReq);
      }
      return env.ASSETS.fetch(request);
    }

    return new Response('Missing ASSETS binding. Hãy kiểm tra lại wrangler.toml.', { status: 500 });
  },
};
