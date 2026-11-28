// Builds a WHERE clause with numbered placeholders ($1, $2, ...).
// Values are never put into the SQL text, so user input cannot change the query.
export function createFilter() {
  const conditions: string[] = [];
  const params: unknown[] = [];
  return {
    params,
    add(sqlWithQuestionMark: string, value: unknown): void {
      params.push(value);
      conditions.push(sqlWithQuestionMark.replace('?', `$${params.length}`));
    },
    where(): string {
      return conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    },
  };
}
