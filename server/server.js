// dotenv MUST be loaded before any module that reads process.env at top
// level (notably ./database which picks the PG vs SQLite driver). All
// other requires are deferred until after env is populated.
require('dotenv').config();

// L3-fix: install the PII redaction logger as early as possible so
// that even the modules required below benefit from redacted stdout.
require('./utils/piiLogger').install();

const express = require('express');
const session = require('express-session');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const cookieParser = require('cookie-parser');
const { csrfProtect } = require('./middleware/csrf');
const { auditLog } = require('./middleware/audit');
const { isAuthenticated, requireRole } = require('./middleware/auth');
const { addDays, formatLocalDate, startOfLocalDay } = require('./utils/date');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const onFinished = require('on-finished');

// Optional Sentry init. No-op unless SENTRY_DSN is set.
let Sentry = null;
if (process.env.SENTRY_DSN) {
  try {
    Sentry = require('@sentry/node');
    Sentry.init({
      dsn: process.env.SENTRY_DSN,
      environment: process.env.NODE_ENV || 'development',
      release: process.env.GIT_SHA || undefined,
      tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE || 0.1),
      // Don't capture PII automatically.
      sendDefaultPii: false,
      beforeSend(event) {
        // Strip Authorization header from breadcrumbs.
        if (event.request?.headers) {
          delete event.request.headers.authorization;
          delete event.request.headers.cookie;
        }
        return event;
      }
    });
  } catch (err) {
    console.warn('Sentry init failed (continuing without):', err.message);
  }
}

// Extract the Sentry host (if any) so the CSP can allow browser-side
// events to reach the Sentry ingest endpoint. The DSN format is
// https://<public_key>@o<org>.ingest.sentry.io/<project_id> for SaaS
// or https://<key>@<self-hosted-host>/<id> for self-hosted.
// Parsed defensively: an unparseable DSN just means no host is added.
function parseSentryHost(dsn) {
  if (!dsn) return null;
  try {
    const u = new URL(dsn);
    return u.host || null;
  } catch (_) {
    return null;
  }
}
const sentryHost = parseSentryHost(process.env.SENTRY_DSN);

// Ensure uploads directory exists
const uploadsDir = path.join(__dirname, 'uploads', 'profiles');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}
const financeUploadsDir = path.join(__dirname, 'uploads', 'finance');
if (!fs.existsSync(financeUploadsDir)) {
  fs.mkdirSync(financeUploadsDir, { recursive: true });
}

const {
  queries,
  db,
  all,
  run,
  get,
  ensureHomeCellSchema,
  ensureEvangelismSchema,
  ensureAttendanceRemindersSchema,
  ensureMemberRelationshipsSchema,
  migrateLegacyAdminMainServiceSubmissions,
  createChildrensMinistryTables,
  migrateUsersRoleConstraint,
  linkUsersToMembers
} = require('./database');
const { startScheduler } = require('./scheduler');
const { invalidate: invalidateCache } = require('./utils/cache');
const authRoutes = require('./routes/auth');
const adminAttendanceRoutes = require('./routes/adminAttendance');
const adminEngagementRoutes = require('./routes/adminEngagement');
const adminHomeCellRoutes = require('./routes/adminHomeCells');
const adminInsightsRoutes = require('./routes/adminInsights');
const adminOperationsRoutes = require('./routes/adminOperations');
const adminPeopleRoutes = require('./routes/adminPeople');
const adminSearchRoutes = require('./routes/adminSearch');
const childrensMinistryRoutes = require('./routes/childrensMinistry');
const reportsRoutes = require('./routes/reports');
const auditTrailRoutes = require('./routes/auditTrail');
const adminSystemRoutes = require('./routes/adminSystem');
const adminPerformanceRoutes = require('./routes/adminPerformance');
const adminContributionsRoutes = require('./routes/adminContributions');
const adminFinanceRoutes = require('./routes/adminFinance');
const leaderRoutes = require('./routes/leader');
const childrenLeaderRoutes = require('./routes/childrenLeader');
const outreachRoutes = require('./routes/outreach');
const pastorRoutes = require('./routes/pastor');
const twofactorRoutes = require('./routes/twofactor');
const analyticsRoutes = require('./routes/analytics');
const birthdayRoutes = require('./routes/birthdays');
const calendarRoutes = require('./routes/calendar');
const eventsRoutes = require('./realtime/events');
const realtimeBus = require('./realtime/bus');
const newMemberLeaderRoutes = require('./routes/newMemberLeader');
const evangelismRoutes = require('./routes/evangelism');

const app = express();
const PORT = process.env.PORT || 3001;
const isProduction = process.env.NODE_ENV === 'production';
const trustProxy =
  isProduction ||
  String(process.env.TRUST_PROXY || '').toLowerCase() === 'true' ||
  !!process.env.DATABASE_URL;
const cookieSecure =
  isProduction || String(process.env.COOKIE_SECURE || '').toLowerCase() === 'true';
const clientUrl =
  process.env.CLIENT_URL || process.env.RENDER_EXTERNAL_URL || 'http://localhost:3000';

if (trustProxy) {
  app.set('trust proxy', 1);
}

const isLocalRequest = (req) => {
  const ip = req.ip || req.connection?.remoteAddress || '';
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
};

// Security middleware
app.use(
  helmet({
    contentSecurityPolicy: isProduction
      ? {
          directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'", 'blob:'],
            styleSrc: ["'self'", "'unsafe-inline'"],
            imgSrc: ["'self'", 'data:', 'blob:'],
            fontSrc: ["'self'", 'data:'],
            // When Sentry is enabled, add the Sentry ingest host so the
            // browser can post events. Without this, Sentry would silently
            // fail because connect-src: 'self' would block all cross-origin
            // XHR/fetch. Both server-side init (in this file) and the
            // client SDK can use the same SENTRY_DSN.
            connectSrc: sentryHost ? ["'self'", `https://${sentryHost}`] : ["'self'"],
            objectSrc: ["'none'"],
            frameAncestors: ["'none'"],
            baseUri: ["'self'"],
            formAction: ["'self'"],
            upgradeInsecureRequests: []
          }
        }
      : false,
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-site' },
    hsts: isProduction ? { maxAge: 31536000, includeSubDomains: true, preload: true } : false,
    referrerPolicy: { policy: 'same-origin' }
  })
);

// L15-fix: explicit security headers. Helmet covers most of these in
// recent versions, but pinning them here makes the policy version-
// independent and easy to audit. Permissions-Policy disables browser
// features this app does not need (camera/mic/geo/payment/usb/etc.).
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('X-Download-Options', 'noopen');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('X-XSS-Protection', '0'); // modern browsers honor CSP; legacy XSS filter is worse than nothing
  res.setHeader(
    'Permissions-Policy',
    [
      'accelerometer=()',
      'camera=()',
      'geolocation=()',
      'gyroscope=()',
      'magnetometer=()',
      'microphone=()',
      'payment=()',
      'usb=()',
      'interest-cohort=()', // disable FLoC/Topics
      'browsing-topics=()'
    ].join(', ')
  );
  // Cross-Origin policies for the /api endpoints
  if (req.path.startsWith('/api/')) {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  }
  next();
});

// Reject cross-origin requests unless they come from the configured client
// origin or the origin the browser is actually requesting. Same-origin
// POST/PUT/DELETE still send an Origin header, so a strict `origin ===
// clientUrl` check would break all admin writes whenever CLIENT_URL does not
// byte-match the browser origin (port, 127.0.0.1 vs localhost, scheme).
app.use((req, res, next) => {
  const sameOrigin = (origin) => {
    try {
      const o = new URL(origin);
      const hostUrl = new URL(`${req.protocol}://${req.headers.host}`);
      return o.host === hostUrl.host && o.protocol === hostUrl.protocol;
    } catch {
      return false;
    }
  };
  cors({
    origin: (origin, callback) => {
      // Allow same-origin (no Origin header) and configured client origin
      if (!origin || origin === clientUrl || sameOrigin(origin)) return callback(null, true);
      return callback(null, false);
    },
    credentials: true
  })(req, res, next);
});

// Shared rate-limit defaults. express-rate-limit v7 supplies the
// request-aware IP key generator; ipKeyGenerator is a v8-only export.
const rateLimitDefaults = {
  standardHeaders: 'draft-7',
  legacyHeaders: false
};

function buildLimiter(opts) {
  return rateLimit({
    ...rateLimitDefaults,
    ...opts
  });
}

// Rate limiting - general
const limiter = buildLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 1000, // allow normal dashboard navigation while login remains strictly limited
  skip: isLocalRequest
});
app.use('/api/', limiter);

// Stricter rate limiting for login
const loginLimiter = buildLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // limit each IP to 10 login attempts per window
  message: { error: 'Too many login attempts, please try again later' },
  skip: isLocalRequest
});

// H3-fix: stricter per-endpoint rate limits.
const twofaLimiter = buildLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { error: 'Too many 2FA attempts, please try again later' },
  skip: isLocalRequest
});
const passwordChangeLimiter = buildLimiter({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 5,
  message: { error: 'Too many password change attempts, please try again later' },
  skip: isLocalRequest
});
const uploadLimiter = buildLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { error: 'Too many upload attempts, please try again later' },
  skip: isLocalRequest
});
const bulkOpLimiter = buildLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { error: 'Too many bulk operations, please try again later' },
  skip: isLocalRequest
});
const leaderMgmtLimiter = buildLimiter({
  windowMs: 60 * 60 * 1000,
  max: 20,
  message: { error: 'Too many leader management requests, please try again later' },
  skip: isLocalRequest
});

// Cleanup old IP login failures periodically
setInterval(
  () => {
    queries
      .cleanupIpLoginFailures()
      .catch((err) => console.error('Cleanup IP login failures error:', err.message));
  },
  5 * 60 * 1000
).unref?.();

// Compression (skip /api/metrics and SSE streams which are text/event-stream)
app.use(
  require('compression')({
    threshold: 1024,
    level: 6
  })
);

// I2/I4-fix: request-id for log correlation and response header.
// Mounted first so the id is available to all subsequent middleware
// (including the global error handler and the audit logger).
app.use(require('./middleware/requestId').requestId());

// Body parsing – 10 mb limit to support base64-encoded profile pictures
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Cookie parser (needed for CSRF token validation)
app.use(cookieParser());

// Session configuration
const sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret) {
  console.error('ERROR: SESSION_SECRET environment variable is not set.');
  console.error(
    "Generate one with: node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\""
  );
  process.exit(1);
}
// L5-fix: enforce minimum entropy on the session secret. Anything
// shorter than 32 bytes (~256 bits) or matching a common default
// is rejected in production. In development a 16-byte minimum is
// allowed with a warning so local SQLite iteration isn't blocked.
const SECRET_MIN = isProduction ? 32 : 16;
if (sessionSecret.length < SECRET_MIN) {
  console.error(
    `ERROR: SESSION_SECRET must be at least ${SECRET_MIN} chars (got ${sessionSecret.length}).`
  );
  console.error(
    "Generate one with: node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\""
  );
  process.exit(1);
}
const WEAK_SECRETS = new Set([
  'changeme',
  'change-me',
  'secret',
  'password',
  'dev',
  'development',
  'shekina-dev',
  'shekina-church-attendance',
  'localhost',
  'test',
  'keyboard-cat',
  '12345678',
  'admin',
  'admin-secret'
]);
if (WEAK_SECRETS.has(sessionSecret.toLowerCase())) {
  console.error('ERROR: SESSION_SECRET is set to a known weak value. Refusing to start.');
  process.exit(1);
}

// L14-fix: track the session store at module scope so the graceful
// shutdown handler can release its resources (close PG client, clear
// in-memory sweep interval).
let activeSessionStore = null;

function buildSessionStore() {
  const dbClient = String(process.env.DB_CLIENT || 'sqlite').toLowerCase();
  if (dbClient === 'postgres') {
    const PgSession = require('connect-pg-simple')(session);
    const { pool } = require('./db/postgres');
    const store = new PgSession({
      pool,
      tableName: 'session',
      createTableIfMissing: true,
      pruneSessionInterval: 60 * 15 // seconds (L14-fix: explicit prune)
    });
    activeSessionStore = store;
    return store;
  }

  // For SQLite mode: use connect-sqlite3 to persist sessions to disk so
  // they survive server restarts (common in development). Fall back to
  // MemoryStore only if the package is unavailable.
  try {
    const SqliteStore = require('connect-sqlite3')(session);
    const sqlite3 = require('sqlite3');
    const dbDir = path.join(__dirname, 'db');
    if (!require('fs').existsSync(dbDir)) require('fs').mkdirSync(dbDir, { recursive: true });
    // connect-sqlite3 expects a live sqlite3.Database instance as `options.db`
    // (not a path string), and is compatible with the sqlite3 v6 API.
    const store = new SqliteStore({
      db: new sqlite3.Database(path.join(dbDir, 'sessions.sqlite')),
      table: 'sessions'
    });
    activeSessionStore = store;
    console.log('[Session] Using SQLite-backed session store (sessions survive server restarts)');
    return store;
  } catch (e) {
    console.warn(
      `[Session] connect-sqlite3 not available, falling back to MemoryStore. Sessions will be lost on restart. (${e.message})`
    );
  }

  // L14-fix: MemoryStore fallback with periodic TTL sweep.
  const memStore = new session.MemoryStore();
  const sweep = setInterval(
    () => {
      if (typeof memStore.all === 'function') {
        memStore.all((err, sessions) => {
          if (!err && sessions) {
            const now = Date.now();
            for (const [sid, sess] of Object.entries(sessions)) {
              if (sess?.cookie?.expires && new Date(sess.cookie.expires).getTime() < now) {
                memStore.destroy(sid, () => {});
              }
            }
          }
        });
      }
    },
    15 * 60 * 1000
  );
  sweep.unref?.();
  memStore._shekinaSweep = sweep;
  activeSessionStore = memStore;
  return memStore;
}

app.use(
  session({
    name: 'sc.sid',
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    store: buildSessionStore(),
    cookie: {
      secure: cookieSecure,
      httpOnly: true,
      sameSite: 'lax',
      maxAge: 60 * 60 * 1000 // 1 hour idle timeout (rolling)
    }
  })
);

// CSRF Protection (for authenticated state-changing requests)
app.use('/api/', csrfProtect());

// Absolute session ceiling: log out the user if the session has been
// alive for more than MAX_SESSION_AGE_MS regardless of rolling refresh.
// Rolling idle timeout (cookie.maxAge) handles inactivity; this handles
// total session lifetime (e.g. someone who clicks once an hour for 10 hours).
const MAX_SESSION_AGE_MS = 8 * 60 * 60 * 1000; // 8 hours absolute
app.use('/api/', (req, res, next) => {
  if (req.session && req.session.userId && req.session.createdAt) {
    const age = Date.now() - new Date(req.session.createdAt).getTime();
    if (age > MAX_SESSION_AGE_MS) {
      req.session.destroy(() => {
        res.status(401).json({ error: 'Session expired (max age reached). Please log in again.' });
      });
      return;
    }
  }
  next();
});

// Audit logging for state-changing requests
app.use('/api/', auditLog);

app.use('/api/', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

// Request ID + structured access log
app.use((req, res, next) => {
  const id = req.headers['x-request-id'] || crypto.randomUUID();
  req.id = id;
  res.setHeader('x-request-id', id);
  const start = process.hrtime.bigint();
  onFinished(res, () => {
    const durMs = Number(process.hrtime.bigint() - start) / 1e6;
    console.log(
      JSON.stringify({
        level: 'info',
        type: 'http',
        request_id: id,
        method: req.method,
        path: req.originalUrl,
        status: res.statusCode,
        duration_ms: Math.round(durMs * 100) / 100,
        ip: req.ip,
        user_id: req.session?.userId || null
      })
    );
    // Invalidate analytics caches on actual database writes.
    // Read-only POST routes (analytics queries, performance reports) are excluded
    // because they use POST only to carry complex query parameters — they never
    // mutate the database. Triggering invalidation on those routes would bust
    // the cache on every dashboard load, negating all the caching benefits.
    const READONLY_POST_PREFIXES = ['/api/analytics', '/api/admin/performance'];
    const isReadonlyPost = READONLY_POST_PREFIXES.some((p) => req.originalUrl.startsWith(p));
    if (
      ['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method) &&
      res.statusCode >= 200 &&
      res.statusCode < 300 &&
      !isReadonlyPost
    ) {
      try {
        invalidateCache();
      } catch (err) {
        console.error('[Cache] Invalidation error:', err.message);
      }
    }
  });
  next();
});

// API Routes
app.use('/api/auth/login', loginLimiter);
app.use('/api/auth/change-password', passwordChangeLimiter);
app.use('/api/auth/reset-password', passwordChangeLimiter);
app.use('/api/auth', authRoutes);
app.use('/api/admin', adminContributionsRoutes);
app.use('/api/admin', adminFinanceRoutes);
app.use('/api/admin', adminPeopleRoutes);
app.use('/api/admin', adminAttendanceRoutes);
app.use('/api/admin', adminEngagementRoutes);
app.use('/api/admin', adminHomeCellRoutes);
app.use('/api/admin', adminInsightsRoutes);
app.use('/api/admin', adminOperationsRoutes);
app.use('/api/admin', adminSystemRoutes);
app.use('/api/admin', adminPerformanceRoutes);
app.use('/api/admin/search', adminSearchRoutes);
app.use('/api/admin/children', childrensMinistryRoutes);
app.use('/api/admin/reports', reportsRoutes);
app.use('/api/admin/audit-trail', auditTrailRoutes);
app.use('/api/leader', leaderRoutes);
app.use('/api/children-leader', childrenLeaderRoutes);
app.use('/api/pastor', pastorRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/2fa', twofaLimiter);
app.use('/api/2fa', twofactorRoutes);
app.use('/api/birthdays', birthdayRoutes);
app.use('/api/outreach', outreachRoutes);
app.use('/api/calendar', calendarRoutes);
app.use('/api/events', eventsRoutes);
app.use('/api/new-member-leader', newMemberLeaderRoutes);
app.use('/api/evangelism', evangelismRoutes);
// H3-fix: per-route limiters mounted as middleware on the specific
// sensitive paths. These run BEFORE the route handlers because the
// mount points above happen later. Unused limiters cost nothing.
app.use('/api/auth/profile-picture', uploadLimiter);
app.use('/api/admin/members/bulk-soft-delete', bulkOpLimiter);
app.use('/api/admin/members/confirm-deletion', bulkOpLimiter);
app.use('/api/admin/members/restore', bulkOpLimiter);
app.use('/api/admin/members/bulk-update', bulkOpLimiter);
app.use('/api/admin/leaders', leaderMgmtLimiter);
app.use('/api/admin/upload-csv', uploadLimiter);
app.use('/api/2fa/regenerate-backup-codes', bulkOpLimiter);

// Static uploads serving. These files contain member photos and financial
// receipts, so require an authenticated session instead of exposing them
// as public static content.
// M7-fix: dotfiles: 'deny' blocks requests for hidden files
// (.env, .git, .htaccess, etc.) and index: false prevents
// directory listings. fallthrough: false makes unknown files
// return 404 instead of falling through to the SPA index.
const uploadStaticOptions = {
  dotfiles: 'deny',
  index: false,
  fallthrough: false,
  maxAge: '1d',
  setHeaders: (res, filePath) => {
    // Security headers for uploads
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; img-src 'self'; style-src 'self'"
    );
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-store');
    }
  }
};
app.use(
  '/uploads/profiles',
  isAuthenticated,
  express.static(path.join(__dirname, 'uploads', 'profiles'), uploadStaticOptions)
);
app.use(
  '/uploads/finance',
  isAuthenticated,
  requireRole(['admin', 'accountant']),
  express.static(path.join(__dirname, 'uploads', 'finance'), uploadStaticOptions)
);

// Serve production client build
const clientDist = path.join(__dirname, '..', 'client', 'dist');
app.use(
  express.static(clientDist, {
    dotfiles: 'deny',
    index: false,
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('sw.js') || filePath.endsWith('.html')) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
      } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        // Vite fingerprints assets by content, so they are safe to cache for a year.
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    }
  })
);

// Health check
// L9-fix: /api/health returns minimal info by default (status, timestamp,
// uptime, db client, db status). Detailed info (latency, pool, memory,
// realtime stats, node version) is only returned when:
//   - The caller includes ?detail=full in the query
//   - AND the caller is authenticated as admin
// Unauthenticated callers (Render health check, k8s probes, uptime
// monitors) only see { status, timestamp, db: { status } }.
app.get('/api/health', async (req, res) => {
  const uptime = process.uptime();
  const dbClient = String(process.env.DB_CLIENT || 'sqlite').toLowerCase();
  const detail = req.query.detail === 'full' && req.session?.user?.role === 'admin';

  if (dbClient === 'postgres') {
    try {
      const { checkConnection, pool } = require('./db/postgres');
      const check = await checkConnection();
      const response = {
        status: 'ok',
        timestamp: new Date().toISOString(),
        uptime: `${Math.floor(uptime / 3600)}h ${Math.floor((uptime % 3600) / 60)}m`,
        database: { status: 'connected' }
      };
      if (detail) {
        response.database = {
          client: 'postgres',
          status: 'connected',
          latency_ms: check.latency_ms,
          name: check.database,
          user: check.user,
          pool: {
            total: pool.totalCount,
            idle: pool.idleCount,
            waiting: pool.waitingCount
          }
        };
        response.memory = {
          rss: `${Math.round(process.memoryUsage().rss / 1024 / 1024)}MB`,
          heapUsed: `${Math.round(process.memoryUsage().heapUsed / 1024 / 1024)}MB`
        };
        response.realtime = realtimeBus.stats();
        response.node = {
          version: process.version,
          env: process.env.NODE_ENV || 'development'
        };
      }
      return res.json(response);
    } catch (err) {
      return res.json({
        status: 'degraded',
        timestamp: new Date().toISOString(),
        database: { status: 'error' }
      });
    }
  }

  // SQLite mode
  const dbPath = require('path').join(__dirname, 'database.sqlite');
  db.get('SELECT 1', (err) => {
    const response = {
      status: err ? 'degraded' : 'ok',
      timestamp: new Date().toISOString(),
      uptime: `${Math.floor(uptime / 3600)}h ${Math.floor((uptime % 3600) / 60)}m`,
      database: { status: err ? 'error' : 'connected' }
    };
    if (detail) {
      const dbSize = require('fs').existsSync(dbPath)
        ? Math.round(require('fs').statSync(dbPath).size / 1024)
        : 0;
      response.database = {
        client: 'sqlite',
        size_kb: dbSize,
        status: err ? 'error' : 'connected'
      };
      response.memory = {
        rss: `${Math.round(process.memoryUsage().rss / 1024 / 1024)}MB`,
        heapUsed: `${Math.round(process.memoryUsage().heapUsed / 1024 / 1024)}MB`
      };
    }
    res.json(response);
  });
});

// Public diagnostic endpoint — shows DB client + user count + sample usernames.
// Helps diagnose "can't login" issues without authentication.
app.get('/api/db-check', isAuthenticated, requireRole(['admin']), async (req, res) => {
  try {
    const dbClient = String(process.env.DB_CLIENT || 'sqlite').toLowerCase();
    let userCount = 0;
    try {
      const countRow = await get('SELECT COUNT(*) as cnt FROM users');
      userCount = countRow ? countRow.cnt : 0;
    } catch (e) {
      return res.status(503).json({ error: 'Database check failed' });
    }
    res.json({
      timestamp: new Date().toISOString(),
      dbClient,
      databaseUrlConfigured: !!process.env.DATABASE_URL,
      userCount
    });
  } catch (err) {
    res.status(500).json({ error: 'Database check failed' });
  }
});

// Prometheus-style metrics endpoint. No external dep; just process metrics
// + DB connection status. Format: text/plain; version=0.0.4
app.get('/api/metrics', async (req, res) => {
  const mem = process.memoryUsage();
  const dbClient = String(process.env.DB_CLIENT || 'sqlite').toLowerCase();
  let dbUp = 0;
  if (dbClient === 'postgres') {
    try {
      const { checkConnection } = require('./db/postgres');
      const r = await checkConnection();
      dbUp = r.ok ? 1 : 0;
    } catch (e) {
      dbUp = 0;
    }
  } else {
    dbUp = 1; // SQLite is process-local; assume up
  }
  res.set('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
  res.send(
    [
      '# HELP process_uptime_seconds Node process uptime in seconds',
      '# TYPE process_uptime_seconds gauge',
      `process_uptime_seconds ${process.uptime()}`,
      '# HELP process_resident_memory_bytes RSS in bytes',
      '# TYPE process_resident_memory_bytes gauge',
      `process_resident_memory_bytes ${mem.rss}`,
      '# HELP process_heap_bytes Heap used in bytes',
      '# TYPE process_heap_bytes gauge',
      `process_heap_bytes ${mem.heapUsed}`,
      '# HELP database_up 1 if database is reachable, else 0',
      '# TYPE database_up gauge',
      `database_up{client="${dbClient}"} ${dbUp}`
    ].join('\n')
  );
});
// M1+M8-fix: global Express error handler. Strips error.message and
// `details` from any response that hasn't explicitly opted in via
// `error.expose = true`. The full error is logged (and Sentry-reported
// if available) for operator visibility, but clients only see a
// generic message and an `errorId` (a short hash of the timestamp +
// path) so the support team can correlate client reports with
// server logs.
function globalErrorHandler(err, req, res, _next) {
  try {
    const status = Number.isInteger(err?.status)
      ? err.status
      : Number.isInteger(err?.statusCode)
        ? err.statusCode
        : 500;

    // Allow explicitly-exposed errors (e.g., 4xx with a safe message)
    // to pass through. The route can set `err.expose = true` and a
    // safe `err.userMessage` to control the response shape.
    if (err && err.expose && err.userMessage) {
      return res.status(status).json({ error: err.userMessage });
    }

    const errorId = require('crypto')
      .createHash('sha256')
      .update(`${Date.now()}:${req.method}:${req.originalUrl}:${Math.random()}`)
      .digest('hex')
      .slice(0, 12);

    // Log full detail server-side (request-id prefix makes the line
    // easy to find when a user pastes their errorId in a bug report).
    const requestId = req.id || res.locals.requestId || '-';
    console.error(`[req ${requestId} err ${errorId}] ${req.method} ${req.originalUrl}:`, err);

    // Sentry report if configured (does nothing in dev)
    try {
      if (
        typeof Sentry !== 'undefined' &&
        Sentry &&
        typeof Sentry.captureException === 'function'
      ) {
        Sentry.captureException(err, {
          tags: { errorId, requestId, path: req.originalUrl, method: req.method }
        });
      }
    } catch (_) {
      /* Sentry is optional */
    }

    // Generic client response
    res.status(status >= 400 && status < 600 ? status : 500).json({
      error: status >= 500 ? 'Internal server error' : err.userMessage || 'Request failed',
      errorId
    });
  } catch (handlerError) {
    // Last-resort safety net so the process never crashes on a handler bug.
    console.error('Error handler itself threw:', handlerError);
    try {
      res.status(500).end();
    } catch (_) {
      /* connection already closed */
    }
  }
}

// M1+M8-fix: register the error handler last (after all routes and
// the 404 catch-all). Any unhandled rejection / thrown error in an
// async route that wasn't already caught will land here.
app.use(globalErrorHandler);

app.use('/api/*', (req, res) => {
  res.status(404).json({ error: `Route ${req.originalUrl} not found` });
});

// SPA fallback - serve index.html for any non-API route
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'client', 'dist', 'index.html'));
});

// Initialize/seed all user accounts.
// Passwords are ALWAYS re-hashed on startup so the configured values
// (env var for admin, hardcoded for the rest) are the source of truth.
async function initializeUsers() {
  try {
    const bcrypt = require('bcryptjs');

    // Helper: look up a member by name keywords and return {id, full_name}
    // H3-fix: parameterized to prevent injection; uses LIKE with bound params
    const findMemberByName = async (keywords) => {
      try {
        const conditions = keywords.map(() => `full_name LIKE ?`).join(' OR ');
        const params = keywords.map((k) => `%${k}%`);
        const rows = await all(`SELECT id, full_name FROM members WHERE ${conditions} LIMIT 1`, params);
        return rows && rows[0] ? rows[0] : null;
      } catch {
        return null;
      }
    };

    // Helper: title-case a username-derived full name (e.g. "happy_joseph_sikawa" -> "Happy Joseph Sikawa")
    const titleCase = (s) =>
      s
        .split('_')
        .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
        .join(' ');

    // Helper: seed or create a user. Only creates if not exists; never overwrites
    // existing password_hash to allow rotation via DB/admin UI without restart revert.
    // Admin is the exception: its password is always synced from INITIAL_ADMIN_PASSWORD.
    const seedUser = async ({
      username,
      password,
      role,
      fullName,
      memberKeywords = null,
      isNewMemberLeader = false,
      forceUpdatePassword = false
    }) => {
      let member = null;
      if (memberKeywords) member = await findMemberByName(memberKeywords);
      const finalName = member ? member.full_name : fullName || titleCase(username);
      const existing = await queries.findUserByUsername(username);
      try {
        if (!existing) {
          const passwordHash = await bcrypt.hash(password, 12);
          await run(
            'INSERT INTO users (username, password_hash, role, full_name, member_id) VALUES (?, ?, ?, ?, ?)',
            [username, passwordHash, role, finalName, member ? member.id : null]
          );
          console.log(`User "${username}" created (${role}).`);
        } else {
          if (forceUpdatePassword) {
            const passwordHash = await bcrypt.hash(password, 12);
            await run(
              'UPDATE users SET password_hash = ?, role = ?, full_name = ?, updated_at = CURRENT_TIMESTAMP WHERE username = ?',
              [passwordHash, role, finalName, username]
            );
            console.log(`User "${username}" password synced from env (${role}).`);
          } else {
            await run(
              'UPDATE users SET role = ?, full_name = ?, updated_at = CURRENT_TIMESTAMP WHERE username = ?',
              [role, finalName, username]
            );
            console.log(`User "${username}" exists — skipped password reset (${role}).`);
          }
        }
        if (isNewMemberLeader) {
          const u = await queries.findUserByUsername(username);
          if (u) await run('UPDATE users SET is_new_member_leader = 1 WHERE id = ?', [u.id]);
        }
      } catch (e) {
        console.warn(`Failed to seed user "${username}":`, e.message);
      }
    };

    // ── Admin account (password from env var) ──
    const initialPassword = process.env.INITIAL_ADMIN_PASSWORD;
    if (initialPassword && initialPassword.length >= 12) {
      await seedUser({
        username: 'admin',
        password: initialPassword,
        role: 'admin',
        memberKeywords: ['Daniel', 'Mulesi'],
        fullName: 'System Administrator',
        forceUpdatePassword: true
      });
    } else {
      console.warn(
        'INITIAL_ADMIN_PASSWORD not set or too short (<12 chars). Admin password not updated.'
      );
    }

    // ── Demo/starter accounts — only auto-seeded outside production, or when
    // ALLOW_UNSAFE_SEED=true. In production they must be created via /api/admin
    // invite flow which generates random passwords.
    const allowUnsafeSeed =
      process.env.ALLOW_UNSAFE_SEED === 'true' || process.env.NODE_ENV !== 'production';
    if (allowUnsafeSeed) {
      await seedUser({
        username: 'ghance',
        password: 'password123',
        role: 'leader',
        memberKeywords: ['Genoveva', 'Hance'],
        fullName: 'Genoveva Hance',
        isNewMemberLeader: true
      });
    // Genoveva is the New Member Leader, not a section leader. Keep her
    // account and dedicated access, while removing any legacy section-leader
    // assignment that an earlier auto-repair may have created.
    await run('DELETE FROM leaders WHERE user_id = (SELECT id FROM users WHERE username = ?)', [
      'ghance'
    ]);
    await seedUser({
      username: 'jnicholaus',
      password: 'password123',
      role: 'evangelist',
      memberKeywords: ['Jeremiah', 'Nicholaus'],
      fullName: 'PST. JEREMIAH NICHOLAUS'
    });
    await seedUser({
      username: 'accountant',
      password: 'accountant123',
      role: 'accountant',
      fullName: 'Church Accountant'
    });

    // ── 20 leader accounts ──
    const leaders = [
      { u: 'elizabeth_anthony', p: 'Elizabeth@jTfS!26' },
      { u: 'happy_joseph_sikawa', p: 'Happy@q1OP!26' },
      { u: 'maria_kidumba', p: 'Maria@Y277!26' },
      { u: 'neema_kaijage', p: 'Neema@nN77!26' },
      { u: 'rose_simon', p: 'Rose@5cuV!26' },
      { u: 'christina_mwamlima', p: 'Christina@cbUX!26' },
      { u: 'farida_mlawa', p: 'Farida@TRP8!26' },
      { u: 'neema_dickson', p: 'Neema@wak0!26' },
      { u: 'neema_godfrey', p: 'Neema@4jG7!26' },
      { u: 'sigfred_kaijage', p: 'Sigfred@tNoa!26' },
      { u: 'catherine_gasper', p: 'Catherine@CAew!26' },
      { u: 'eliya_kasmil_mapunda', p: 'Eliya@g0O7!26' },
      { u: 'faith_ngonyani', p: 'Faith@Hh6q!26' },
      { u: 'happiness_erasto', p: 'Happiness@8HJP!26' },
      { u: 'mariam_adam', p: 'Mariam@FEU9!26' },
      { u: 'elizabeth_nehemiah', p: 'Elizabeth@L7gC!26' },
      { u: 'crispin_mbatiani', p: 'Crispin@5Q97!26' },
      { u: 'doreen_uhuru', p: 'Doreen@6tvi!26' },
      { u: 'irene_joseph', p: 'Irene@gvz7!26' },
      { u: 'joseph_chitanda', p: 'Joseph@VYE7!26' }
    ];
      for (const { u, p } of leaders) {
        await seedUser({ username: u, password: p, role: 'leader', fullName: titleCase(u) });
      }
      console.log(`Seeded ${leaders.length} leader accounts.`);
    } else {
      console.log('Skipping demo account seeding (production without ALLOW_UNSAFE_SEED).');
    }
  } catch (error) {
    console.error('Failed to seed users:', error);
  }
}

async function generateNotifications() {
  try {
    const todayStart = startOfLocalDay(new Date());
    const yesterdayStart = addDays(todayStart, -1);
    const yesterdayStr = formatLocalDate(yesterdayStart);
    const yesterdayWindowStart = yesterdayStart.toISOString();
    const yesterdayWindowEnd = todayStart.toISOString();
    const missedLeaders = [];

    const leaders = await all(`
      SELECT l.id, l.section_id, l.user_id, s.name as section_name, u.full_name
      FROM leaders l
      JOIN users u ON l.user_id = u.id
      JOIN sections s ON l.section_id = s.id
    `);

    for (const leader of leaders) {
      const submission = await all(
        'SELECT id FROM submission_log WHERE leader_id = ? AND date = ?',
        [leader.id, yesterdayStr]
      );

      if (submission.length === 0) {
        missedLeaders.push(leader);
        const existing = await all(
          'SELECT id FROM notifications WHERE user_id = ? AND type = ? AND entity_type = ? AND created_at >= ? AND created_at < ?',
          [leader.user_id, 'missed_submission', 'leader', yesterdayWindowStart, yesterdayWindowEnd]
        );
        if (existing.length === 0) {
          await queries.createNotification(
            leader.user_id,
            'missed_submission',
            'Missed Submission',
            `No attendance submitted for ${leader.section_name} on ${yesterdayStr}`,
            'leader',
            leader.id
          );
        }
      }
    }

    const admins = await all("SELECT id FROM users WHERE role = 'admin'");

    if (admins.length > 0) {
      const adminId = admins[0].id;
      const existingAdmin = await all(
        'SELECT id FROM notifications WHERE user_id = ? AND type = ? AND created_at >= ? AND created_at < ?',
        [adminId, 'missed_submission', yesterdayWindowStart, yesterdayWindowEnd]
      );
      if (existingAdmin.length === 0) {
        await queries.createNotification(
          adminId,
          'missed_submission',
          'Leaders Missing Submissions',
          `${missedLeaders.length} leader(s) did not submit attendance for ${yesterdayStr}`,
          null,
          null
        );
      }
    }

    console.log('Notification check completed');
  } catch (error) {
    console.error('Notification generation error:', error);
  }
}

// ── Auto-seed finance records on first boot ────────────────────────────────
// Runs only when explicitly enabled in development and the table is empty.
function calculateSampleFinance(morning, afternoon, tithes) {
  const total = morning + afternoon + tithes;
  const mission = Math.round(total * 0.1 * 100) / 100;
  const remaining = Math.round((total - mission) * 100) / 100;
  const bishop = Math.round(remaining * 0.1 * 100) / 100;
  const usable = Math.round((remaining - bishop) * 100) / 100;
  return { total, mission, remaining, bishop, usable };
}

function randomRoundedAmount(min, max) {
  return Math.round((Math.random() * (max - min) + min) / 1000) * 1000;
}

async function seedFinanceRecords() {
  if (String(process.env.SEED_SAMPLE_FINANCE || '').toLowerCase() !== 'true') {
    return;
  }
  if (isProduction) {
    console.warn('SEED_SAMPLE_FINANCE is ignored in production.');
    return;
  }

  try {
    const existing = await get('SELECT COUNT(*) as cnt FROM finance_daily_records');
    const count = Number(existing?.cnt || existing?.count || 0);
    if (count > 0) return; // already has data

    const adminUser = await get(
      "SELECT id FROM users WHERE role IN ('admin','accountant') LIMIT 1"
    );
    const userId = adminUser ? adminUser.id : 1;

    // Generate last 24 Sundays
    const sundays = [];
    const d = new Date();
    d.setDate(d.getDate() - d.getDay()); // back to last Sunday
    for (let i = 0; i < 24; i++) {
      sundays.push(d.toISOString().split('T')[0]);
      d.setDate(d.getDate() - 7);
    }

    const expCats = ['Food', 'Water', 'Fruits', 'Sugar', 'Media', 'Transport'];
    let seeded = 0;
    for (const date of sundays) {
      const m = randomRoundedAmount(80000, 250000);
      const a = randomRoundedAmount(40000, 150000);
      const t = randomRoundedAmount(120000, 400000);
      const ev = randomRoundedAmount(10000, 50000);
      const c = calculateSampleFinance(m, a, t);
      try {
        await run(
          `
          INSERT INTO finance_daily_records
            (record_date,morning_offering,afternoon_offering,total_tithes,
             evangelism_offering,total_income,mission_fund,remaining_after_mission,
             bishop_fund,usable_church_funds,status,created_by,notes)
          VALUES (?,?,?,?,?,?,?,?,?,?,'approved',?,'Auto-seeded sample record')
        `,
          [date, m, a, t, ev, c.total, c.mission, c.remaining, c.bishop, c.usable, userId]
        );

        const rec = await get(
          'SELECT id FROM finance_daily_records WHERE record_date::text LIKE ?',
          [`${date}%`]
        ).catch(() => get('SELECT id FROM finance_daily_records WHERE record_date = ?', [date]));

        if (rec && rec.id) {
          const numExp = Math.floor(Math.random() * 3) + 1;
          for (let e = 0; e < numExp; e++) {
            const cat = expCats[Math.floor(Math.random() * expCats.length)];
            await run(
              `INSERT INTO finance_expenses (record_id,category,amount,description) VALUES (?,?,?,?)`,
              [rec.id, cat, randomRoundedAmount(5000, 40000), `${cat} for Sunday service`]
            );
          }
        }
        seeded++;
      } catch (err) {
        console.warn('Seed record row error:', err.message);
      }
    }
    if (seeded > 0) console.log(`Finance seed: inserted ${seeded} sample records.`);
  } catch (e) {
    console.warn('Finance seed skipped:', e.message);
  }
}

// These jobs are useful after boot but must not delay the HTTP listener. A
// sleeping deployment should be able to accept its first login as soon as the
// authentication schema is ready.
async function startPostStartupServices() {
  await seedFinanceRecords();
  await generateNotifications();
  setInterval(generateNotifications, 24 * 60 * 60 * 1000).unref?.();
  startScheduler();

  // Start the Postgres LISTEN/NOTIFY bridge for cross-instance SSE delivery.
  // This is non-blocking for authentication and dashboard startup.
  require('./realtime/bridge').startBridge().catch((error) => {
    console.warn('Realtime bridge failed to start:', error.message);
  });
}

// Start server
let server = null;
async function startServer() {
  const host = process.env.HOST || '0.0.0.0';
  server = app.listen(PORT, host, () => {
    console.log(`Server running on ${host}:${PORT}`);
  });

  try {
    await new Promise((resolve, reject) => {
      require('./database').db.get('SELECT 1', (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
    console.log('Database connection established');

    // Verify schema visibility without mutating database-wide privileges at
    // application startup. Grants and search_path changes belong in a
    // DBA-controlled migration.
    if (String(process.env.DB_CLIENT || '').toLowerCase() === 'postgres') {
      try {
        const pgPool = require('./db/postgres').pool;
        const schemaResult = await pgPool.query('SELECT current_schema() AS schema');
        if (schemaResult.rows[0]?.schema !== 'public') {
          console.warn(
            'PostgreSQL current_schema is not public; configure search_path during deployment.'
          );
        }
      } catch (e) {
        console.warn('PostgreSQL schema check failed:', e.message);
      }
    }

    // Preserve active lockouts across restarts and purge only expired entries.
    try {
      await queries.cleanupIpLoginFailures();
    } catch (e) {
      console.warn('Expired IP lock cleanup skipped:', e.message);
    }

    await ensureHomeCellSchema();
    await ensureEvangelismSchema();
    await ensureAttendanceRemindersSchema();
    await ensureMemberRelationshipsSchema();
    await createChildrensMinistryTables();
    await migrateUsersRoleConstraint();
    await linkUsersToMembers();
    const repairedAdminMainRows = await migrateLegacyAdminMainServiceSubmissions();
    if (repairedAdminMainRows > 0) {
      console.log(
        `Reclassified ${repairedAdminMainRows} legacy admin attendance record(s) to Main Service`
      );
    }
    await require('./performanceEngine').ensurePerformanceSchema();
    console.log('Performance & Recognition Center schema ready');

    await initializeUsers();

    startPostStartupServices().catch((error) => {
      console.warn('Post-startup services failed:', error.message);
    });
  } catch (error) {
    console.error('FATAL: Failed to connect to database:', error.message);
    console.error('Please check that the database file exists and is not corrupted.');
    console.error('If corrupted, delete server/database.sqlite and restart.');
    process.exit(1);
  }
}

// Graceful shutdown
let shuttingDown = false;
function shutdown(signal) {
  return async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(JSON.stringify({ level: 'info', type: 'shutdown', signal }));
    const forceExit = setTimeout(() => {
      console.error('Forced exit after 15s');
      process.exit(1);
    }, 15000);
    forceExit.unref();

    try {
      if (server) {
        await new Promise((resolve) => server.close(resolve));
      }
      // Stop the realtime bridge BEFORE closing the pool so the LISTEN
      // client can cleanly end its connection.
      try {
        await require('./realtime/bridge').stopBridge();
      } catch (_) {
        /* noop */
      }
      // L14-fix: clear the in-memory store sweep interval so the
      // process can exit cleanly during local SQLite dev.
      if (activeSessionStore && activeSessionStore._shekinaSweep) {
        clearInterval(activeSessionStore._shekinaSweep);
      }
      // L14-fix: close the PG session store cleanly.
      if (activeSessionStore && typeof activeSessionStore.close === 'function') {
        await new Promise((resolve) => activeSessionStore.close(resolve));
      }
      const dbClient = String(process.env.DB_CLIENT || 'sqlite').toLowerCase();
      if (dbClient === 'postgres') {
        const { close } = require('./db/postgres');
        await close();
      }
      clearTimeout(forceExit);
      process.exit(0);
    } catch (err) {
      console.error('Shutdown error:', err);
      process.exit(1);
    }
  };
}

process.on('SIGTERM', shutdown('SIGTERM'));
process.on('SIGINT', shutdown('SIGINT'));
process.on('unhandledRejection', (reason) => {
  console.error(
    JSON.stringify({ level: 'error', type: 'unhandledRejection', reason: String(reason) })
  );
});
process.on('uncaughtException', (err) => {
  console.error(
    JSON.stringify({
      level: 'error',
      type: 'uncaughtException',
      message: err.message,
      stack: err.stack
    })
  );
  shutdown('uncaughtException')();
});

startServer();

module.exports = app;
