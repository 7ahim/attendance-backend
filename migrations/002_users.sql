CREATE TABLE users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name          TEXT NOT NULL CHECK (length(trim(name)) > 0),
  -- Emails are stored lowercase so the UNIQUE constraint is case-insensitive.
  email         TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin', 'manager', 'employee')),
  department_id UUID REFERENCES departments (id),
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Managers and employees must belong to a department; only admins may have none.
  CONSTRAINT users_department_required
    CHECK (role = 'admin' OR department_id IS NOT NULL)
);

CREATE INDEX users_department_id_idx ON users (department_id);
