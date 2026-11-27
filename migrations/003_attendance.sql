CREATE TABLE attendance (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES users (id),
  work_date     DATE NOT NULL,
  check_in_at   TIMESTAMPTZ NOT NULL,
  check_out_at  TIMESTAMPTZ,
  is_late       BOOLEAN NOT NULL DEFAULT FALSE,
  left_early    BOOLEAN NOT NULL DEFAULT FALSE,
  worked_minutes INTEGER CHECK (worked_minutes IS NULL OR worked_minutes >= 0),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- The database itself makes a duplicate check-in impossible.
  CONSTRAINT attendance_one_per_user_per_day UNIQUE (user_id, work_date),
  CONSTRAINT attendance_checkout_after_checkin
    CHECK (check_out_at IS NULL OR check_out_at > check_in_at)
);

CREATE INDEX attendance_work_date_idx ON attendance (work_date);
