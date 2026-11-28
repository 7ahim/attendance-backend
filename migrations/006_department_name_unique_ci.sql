-- "Sales" and "sales" must not both exist.
CREATE UNIQUE INDEX departments_name_lower_idx ON departments (lower(name));
