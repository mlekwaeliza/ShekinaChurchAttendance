const sqlite3 = require('sqlite3');
const { createQueries } = require('../db/queries');

let db;
const execute = (sql) =>
  new Promise((resolve, reject) => db.exec(sql, (err) => (err ? reject(err) : resolve())));
const all = (sql, args) =>
  new Promise((resolve, reject) =>
    db.all(sql, args, (err, rows) => (err ? reject(err) : resolve(rows)))
  );
const attention = (service = 'all') =>
  createQueries({ all, usePostgres: false }).getNeedsAttention(service, '2026-06-30');
const original = process.env.DB_CLIENT;
beforeAll(() => {
  process.env.DB_CLIENT = 'sqlite';
});
afterAll(() => {
  if (original === undefined) delete process.env.DB_CLIENT;
  else process.env.DB_CLIENT = original;
});
beforeEach(async () => {
  db = new sqlite3.Database(':memory:');
  await execute(`
    CREATE TABLE members(id,full_name,section_id,is_active,hide_from_birthday_list,date_of_birth,show_age_to_leaders,visitor_date,created_at,status,opt_out_services);
    CREATE TABLE sections(id,name);
    CREATE TABLE service_types(id,name,is_active);
    CREATE TABLE attendance(member_id,service_type_id,date,status);
    INSERT INTO sections VALUES (1,'North');
    INSERT INTO service_types VALUES(1,'Sunday',1),(2,'Midweek',1);
    INSERT INTO members VALUES(1,'Sample',1,1,0,NULL,0,NULL,'2026-01-01','Member','[]');
    INSERT INTO attendance VALUES (1,1,'2026-06-28','absent'),(2,1,'2026-06-28','present'),(3,1,'2026-06-28','present'),
      (1,1,'2026-06-21','absent'),(1,1,'2026-06-14','absent'),(1,1,'2026-07-05','present');
  `);
});
afterEach(() => new Promise((resolve) => db.close(() => resolve())));
test('uses distinct dates per service and ignores future services', async () => {
  expect((await attention(1))[0].service_history).toEqual([
    { service: 'Sunday', dates: ['2026-06-28', '2026-06-21', '2026-06-14'] }
  ]);
  expect(await attention(2)).toEqual([]);
  await execute(
    "INSERT INTO attendance VALUES (1,2,'2026-06-03','absent'),(1,2,'2026-06-10','absent'),(1,2,'2026-06-17','absent')"
  );
  expect((await attention())[0].service_history).toHaveLength(2);
});
test.each([
  "UPDATE attendance SET status='excused' WHERE date='2026-06-21'",
  "UPDATE attendance SET status='present' WHERE date='2026-06-14'",
  "DELETE FROM attendance WHERE date='2026-06-21'",
  "INSERT INTO attendance VALUES(2,1,'2026-06-29','present')",
  'UPDATE members SET is_active=0',
  'UPDATE members SET opt_out_services=\'["Sunday"]\'',
  "UPDATE members SET status='Visitor'",
  "UPDATE members SET created_at='2026-06-18'"
])('no false alert after %s', async (sql) => {
  await execute(sql);
  expect(await attention()).toEqual([]);
});
