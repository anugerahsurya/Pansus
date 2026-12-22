-- Initial schema for Pansus BPS 1300 on Supabase Postgres
-- Project ref: rdknonetdrrhzmnwyiiy

CREATE TABLE IF NOT EXISTS public.monitoring_records (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS public.monitoring_objects (
  key TEXT PRIMARY KEY,
  data BYTEA NOT NULL
);

CREATE TABLE IF NOT EXISTS public.monitoring_access_logs (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  tenant TEXT NOT NULL,
  dashboard_id TEXT,
  body JSONB NOT NULL
);

CREATE INDEX IF NOT EXISTS monitoring_access_logs_dashboard
  ON public.monitoring_access_logs (tenant, dashboard_id, at DESC);

-- Security: Enable Row Level Security and revoke public PostgREST access.
-- Backend server connects via Postgres DATABASE_URL directly (table owner bypasses RLS).
ALTER TABLE public.monitoring_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.monitoring_objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.monitoring_access_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.monitoring_records FROM anon, authenticated;
REVOKE ALL ON TABLE public.monitoring_objects FROM anon, authenticated;
REVOKE ALL ON TABLE public.monitoring_access_logs FROM anon, authenticated;
