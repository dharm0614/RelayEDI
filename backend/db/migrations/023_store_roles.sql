-- Store-scoped membership, pending invites, and expanded org roles.

ALTER TABLE organization_members DROP CONSTRAINT IF EXISTS organization_members_role_check;
ALTER TABLE organization_members
  ADD CONSTRAINT organization_members_role_check
  CHECK (role IN ('owner', 'admin', 'user', 'store_manager', 'accountant', 'org_admin'));

CREATE TABLE IF NOT EXISTS store_members (
  id SERIAL PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'store_manager'
    CHECK (role IN ('store_manager', 'accountant')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (store_id, user_id)
);

CREATE TABLE IF NOT EXISTS store_invites (
  id SERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'store_manager'
    CHECK (role IN ('admin', 'store_manager', 'accountant', 'user')),
  token_hash TEXT NOT NULL UNIQUE,
  invited_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_store_members_user ON store_members (user_id);
CREATE INDEX IF NOT EXISTS idx_store_members_store ON store_members (store_id);
CREATE INDEX IF NOT EXISTS idx_store_invites_org ON store_invites (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_store_invites_email ON store_invites (email);

-- Legacy org "user" members keep access to every store they already used.
INSERT INTO store_members (store_id, user_id, role)
SELECT s.id, m.user_id, 'store_manager'
FROM organization_members m
JOIN stores s ON s.organization_id = m.organization_id
WHERE m.role IN ('user', 'store_manager', 'accountant')
ON CONFLICT (store_id, user_id) DO NOTHING;
