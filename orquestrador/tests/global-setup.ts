import { migrate } from '../src/db/migrate';

export default async function setup() {
  const url = process.env.TEST_DATABASE_URL ?? 'postgres://orq:orq@localhost:5435/orquestrador_test';
  await migrate(url);
}
