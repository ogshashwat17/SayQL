import { fileURLToPath } from "node:url";
import express from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import OpenAI from "openai";
import pg from "pg";

const missing = ["AI_API_KEY", "AI_BASE_URL", "AI_MODEL", "DATABASE_URL"].filter((name) => !process.env[name]);
if (missing.length) {
  console.error(`Fill in these values in server/.env: ${missing.join(", ")}`);
  process.exit(1);
}

// Keep dates as plain text such as 2026-12-31. The default converts them to a timezone.
pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value);

// True on the hosting site. The limits and saved answers below are off on your own computer,
// so the accuracy check always gets fresh answers.
const isProduction = process.env.NODE_ENV === "production";

const app = express();
app.use(express.json());
app.use(express.static(fileURLToPath(new URL("../client/dist", import.meta.url))));

// Nemotron and Qwen can think for a long time before answering, which SQL does not need.
// Each provider has its own setting to turn that off.
function withoutThinking(baseURL, model) {
  if (baseURL.includes("nvidia.com")) return { chat_template_kwargs: { enable_thinking: false } };
  if (baseURL.includes("openrouter.ai")) {
    // GLM 5.3 always thinks. It can only be told to think less.
    return { reasoning: model.startsWith("z-ai/glm-5.3") ? { effort: "low" } : { enabled: false } };
  }
  if (baseURL.includes("groq.com") && model.startsWith("qwen/")) return { reasoning_effort: "none" };
  return {};
}

// Works with any provider that follows the OpenAI format, such as NVIDIA or Groq.
// The BACKUP_ values are optional. A backup answers when the main model fails.
// A model setting can list several models separated by commas. They are tried in that order.
const providers = ["", "BACKUP_"]
  .flatMap((prefix) =>
    (process.env[`${prefix}AI_MODEL`] ?? "").split(",").map((model) => ({
      apiKey: process.env[`${prefix}AI_API_KEY`],
      baseURL: process.env[`${prefix}AI_BASE_URL`],
      model: model.trim(),
    })),
  )
  .filter(({ apiKey, baseURL, model }) => apiKey && baseURL && model)
  .map(({ apiKey, baseURL, model }) => ({
    model,
    options: withoutThinking(baseURL, model),
    client: new OpenAI({ apiKey, baseURL, timeout: 30_000, maxRetries: 0 }),
  }));
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
// Without this, a dropped idle connection would crash the server.
db.on("error", (error) => console.error("Database connection lost:", error.message));

const SYSTEM_PROMPT = `You write PostgreSQL. Reply with one SELECT query only, no explanation.
The query must start with SELECT or WITH and every output column needs a unique name.
When a result row is about one order, delivery, invoice or payment, include orders.id AS order_id.
When asked which customers or products, return each one once and leave order_id out.
Return only the columns needed to answer. Show names rather than ids for customers and products.
If asked to add, change or delete data, reply with exactly NOT_ALLOWED. Any question that only asks for information is allowed, including about money received or paid.
If the tables hold no data that could answer the question, reply with CANNOT_ANSWER: and one short sentence saying what is missing. There is no data on costs, profit, stock, employees or reviews. Never return NULL or a guess in place of missing data.
Questions may have spelling mistakes or be in another language. Work out what is meant.
"First" and "last" orders go by order_date, then id.
When comparing groups, return one row per group with the same columns for each, not one wide row.
To compare two lists, such as the first 10 and last 10, return one row per item with a group_name column that says which list it is in.
To count or add up by ranges, give each row its label in a subquery, then group by that label outside:
SELECT label, COUNT(*) AS n FROM (SELECT CASE WHEN ... THEN '...' ELSE '...' END AS label FROM ...) AS labelled GROUP BY label
Subtracting two dates gives a whole number of days.
Put parentheses around each part of a UNION that has its own ORDER BY or LIMIT:
SELECT * FROM ((SELECT 'First' AS group_name, ... ORDER BY ... LIMIT 10) UNION ALL (SELECT 'Last' AS group_name, ... ORDER BY ... LIMIT 10)) AS lists
Tables:
customers(id, name, city)
products(id, name, category, price)  -- category: 'Electronics', 'Home', 'Stationery' or 'Bags'
orders(id, customer_id, order_date, total)
order_items(id, order_id, product_id, quantity, unit_price)
deliveries(id, order_id, courier, status, shipped_on, delivered_on)  -- status: 'pending', 'shipped', 'delivered' or 'returned'
invoices(id, order_id, amount, issued_on, due_on, status)  -- status: 'paid', 'partial' or 'unpaid'
payments(id, invoice_id, amount, paid_on, method)  -- method: 'UPI', 'card', 'cash' or 'bank transfer'
Each *_id column refers to the id of that table.
"Sales" means the sum of orders.total. An invoice's outstanding balance is its amount minus its payments; an invoice may have no payments or several.
Never count the same amount twice. An order has several order_items and an invoice has several payments, so joining them repeats orders.total and invoices.amount.
WRONG: SELECT SUM(o.total), SUM(i.quantity) FROM orders o JOIN order_items i ON i.order_id = o.id
RIGHT: SELECT SUM(o.total), SUM(i.units) FROM orders o JOIN (SELECT order_id, SUM(quantity) AS units FROM order_items GROUP BY order_id) i ON i.order_id = o.id
Do the same for payments, grouped by invoice_id, with a LEFT JOIN and COALESCE because some invoices have none.
An invoice is overdue when due_on is before CURRENT_DATE and its status is not 'paid'.`;

function cleanSql(text) {
  const answer = (text ?? "").replace(/^[\s\S]*<\/think>/i, ""); // some models include their reasoning
  const block = answer.match(/```(?:\w+\n)?([\s\S]*?)```/); // others add text around the SQL
  return (block ? block[1] : answer).trim().replace(/[;\s]+$/, "");
}

const waitSeconds = (error) => Number(error.headers?.get("retry-after") || 60);

// Each new attempt starts with the next model, because a model tends to repeat its own mistake.
async function askModel(messages, attempt) {
  const errors = [];
  const start = (attempt - 1) % providers.length;
  for (const { client, model, options } of [...providers.slice(start), ...providers.slice(0, start)]) {
    try {
      const reply = await client.chat.completions.create({ model, temperature: 0, messages, ...options });
      return { model, sql: cleanSql(reply.choices[0].message.content) };
    } catch (error) {
      console.error(`${model} failed: ${error.message}`);
      errors.push(error);
    }
  }
  // Report the shortest wait, because any one model is enough to answer.
  const limited = errors.filter((error) => error instanceof OpenAI.RateLimitError);
  throw limited.sort((a, b) => waitSeconds(a) - waitSeconds(b))[0] ?? errors[0];
}

const MAX_ROWS = 100;
const MAX_ATTEMPTS = 3;

const isReadQuery = (sql) => /^[\s(]*(select|with)\b/i.test(sql);

// Three safeguards: the database user can only read, the transaction is read-only,
// and extended mode makes PostgreSQL refuse more than one statement.
async function runQuery(sql) {
  const client = await db.connect();
  try {
    await client.query("BEGIN READ ONLY");
    const { fields, rows } = await client.query({
      text: `SELECT * FROM (${sql}\n) AS q LIMIT ${MAX_ROWS + 1}`,
      rowMode: "array",
      queryMode: "extended",
    });
    // Number repeated column names, so that no column replaces another.
    const names = [];
    for (const { name } of fields) {
      let unique = name;
      for (let n = 2; names.includes(unique); n++) unique = `${name}_${n}`;
      names.push(unique);
    }
    return {
      rows: rows.slice(0, MAX_ROWS).map((row) => Object.fromEntries(row.map((cell, i) => [names[i], cell]))),
      more: rows.length > MAX_ROWS,
    };
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    client.release();
  }
}

// PostgreSQL errors about the query itself carry a 5-character code. Classes 08, 28, 3D and 57
// are connection, login, missing database and shutdown: new SQL will not fix those.
// 57014 is the exception. It means the query was too slow, and a simpler one may work.
const isBadSql = (error) =>
  error instanceof pg.DatabaseError && (error.code === "57014" || !/^(08|28|3D|57)/.test(error.code ?? ""));

// Repeated questions are answered from memory for an hour, without using the AI.
const SAVED_FOR = 60 * 60 * 1000;
const MAX_SAVED = 500;
const saved = new Map();
const keyFor = (question) => String(question ?? "").trim().toLowerCase().replace(/\s+/g, " ").replace(/[?.!]+$/, "");

function answerFromMemory(req, res, next) {
  const hit = saved.get(keyFor(req.body?.question));
  if (hit && Date.now() - hit.time < SAVED_FOR) return res.json(hit.answer);
  next();
}

function save(question, answer) {
  if (!isProduction) return;
  saved.delete(keyFor(question));
  saved.set(keyFor(question), { time: Date.now(), answer });
  if (saved.size > MAX_SAVED) saved.delete(saved.keys().next().value);
}

const limit = (max, keyGenerator) =>
  rateLimit({
    windowMs: 60 * 1000,
    limit: max,
    keyGenerator,
    skip: () => !isProduction,
    message: { error: "Too many questions right now. Wait a minute and try again." },
  });

// A visitor can fake the forwarded address, so the limit for everyone together is the real protection.
const visitor = (req) => ipKeyGenerator(req.get("x-forwarded-for")?.split(",")[0].trim() || req.ip);
const limits = [limit(8, visitor), limit(30, () => "everyone")];

app.post("/ask", answerFromMemory, limits, async (req, res) => {
  const question = req.body?.question;
  if (typeof question !== "string" || !question.trim()) {
    return res.status(400).json({ error: "Type a question" });
  }
  if (question.length > 500) {
    return res.status(400).json({ error: "That question is too long. Keep it under 500 characters." });
  }

  const messages = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: question.trim() },
  ];

  try {
    let lastSql;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const { sql, model } = await askModel(messages, attempt);
      if (/^NOT_ALLOWED/.test(sql) || /^(insert|update|delete|drop|alter|create|truncate|grant)\b/i.test(sql)) {
        return res.status(400).json({
          error: "I can only look things up, not change anything. Try asking about orders, deliveries or payments.",
        });
      }
      if (/^CANNOT_ANSWER/.test(sql)) {
        const reason = sql.replace(/^CANNOT_ANSWER:?\s*/, "");
        return res.status(400).json({ error: `I can't answer that from this data. ${reason}`.trim() });
      }

      let problem = "it is not a single SELECT query";
      if (isReadQuery(sql)) {
        lastSql = sql;
        try {
          const answer = { sql, model, ...(await runQuery(sql)) };
          save(question, answer);
          return res.json(answer);
        } catch (error) {
          if (!isBadSql(error)) throw error;
          problem = [error.message, error.hint].filter(Boolean).join(". Hint: ");
        }
      }
      console.error(`Attempt ${attempt} (${model}) failed: ${problem}\n${sql}`);
      messages.push(
        { role: "assistant", content: sql || "(empty)" },
        { role: "user", content: `That failed: ${problem}. Rewrite the query a different way. Reply with the SQL only.` },
      );
    }
    res.status(422).json({
      error: "I could not turn that into a working query. Try wording it differently or splitting it into smaller questions.",
      sql: lastSql,
    });
  } catch (error) {
    if (error instanceof OpenAI.RateLimitError) {
      const minutes = Math.ceil(waitSeconds(error) / 60);
      return res.status(429).json({
        error: `The AI usage limit is reached. Try again in about ${minutes} minute${minutes === 1 ? "" : "s"}.`,
      });
    }
    console.error(error);
    res.status(500).json({ error: "Could not answer that question" });
  }
});

app.get("/overview", async (req, res) => {
  try {
    const [totals, months, categories, deliveries] = await Promise.all([
      db.query(`SELECT
        (SELECT COUNT(*) FROM orders)::int AS orders,
        (SELECT COALESCE(SUM(total), 0) FROM orders)::float AS sales,
        ((SELECT COALESCE(SUM(amount), 0) FROM invoices) - (SELECT COALESCE(SUM(amount), 0) FROM payments))::float AS outstanding,
        (SELECT COUNT(*) FROM invoices WHERE status <> 'paid' AND due_on < CURRENT_DATE)::int AS overdue`),
      db.query(`SELECT TO_CHAR(DATE_TRUNC('month', order_date), 'Mon YYYY') AS label, SUM(total)::float AS value
        FROM orders GROUP BY DATE_TRUNC('month', order_date) ORDER BY DATE_TRUNC('month', order_date) DESC LIMIT 6`),
      db.query(`SELECT p.category AS label, SUM(i.quantity * i.unit_price)::float AS value
        FROM order_items i JOIN products p ON p.id = i.product_id GROUP BY p.category ORDER BY value DESC`),
      db.query("SELECT status AS label, COUNT(*)::int AS value FROM deliveries GROUP BY status ORDER BY value DESC"),
    ]);
    res.json({
      ...totals.rows[0],
      months: months.rows.reverse(),
      categories: categories.rows,
      deliveries: deliveries.rows,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Could not load the dashboard" });
  }
});

// Finds the orders behind an answer that lists customers, products or cities, in the answer's sequence.
const ORDERS_BY_NAME = {
  customers: `SELECT o.id FROM orders o JOIN customers c ON c.id = o.customer_id
    WHERE c.name = ANY($1::text[]) ORDER BY ARRAY_POSITION($1::text[], c.name), o.order_date DESC, o.id DESC LIMIT $2`,
  products: `SELECT o.id FROM orders o JOIN order_items i ON i.order_id = o.id JOIN products p ON p.id = i.product_id
    WHERE p.name = ANY($1::text[]) GROUP BY o.id ORDER BY MIN(ARRAY_POSITION($1::text[], p.name)), o.order_date DESC, o.id DESC LIMIT $2`,
  cities: `SELECT o.id FROM orders o JOIN customers c ON c.id = o.customer_id
    WHERE c.city = ANY($1::text[]) ORDER BY ARRAY_POSITION($1::text[], c.city), o.order_date DESC, o.id DESC LIMIT $2`,
};

async function findByName(names) {
  for (const [source, sql] of Object.entries(ORDERS_BY_NAME)) {
    const { rows } = await db.query(sql, [names, MAX_ROWS]);
    if (rows.length) return { source, ids: rows.map((row) => row.id) };
  }
  return { source: "latest", ids: [] };
}

// /graph?ids=3,7 returns those orders in that sequence. /graph?name=Asha&name=Ravi returns the
// orders of those customers, products or cities. With neither, it returns the 5 latest.
app.get("/graph", async (req, res) => {
  const names = [req.query.name ?? []].flat().map(String).slice(0, MAX_ROWS);
  let source = "orders";
  let ids = String(req.query.ids ?? "").split(",").filter((id) => /^\d{1,9}$/.test(id)).map(Number).slice(0, MAX_ROWS);
  try {
    if (!ids.length) ({ source, ids } = await findByName(names));
    const { rows } = await db.query(
      `SELECT o.id, o.order_date::text, o.total::float, c.name AS customer, c.city,
        (SELECT COALESCE(JSON_AGG(JSON_BUILD_OBJECT('id', i.id, 'name', p.name, 'quantity', i.quantity) ORDER BY i.id), '[]')
          FROM order_items i JOIN products p ON p.id = i.product_id WHERE i.order_id = o.id) AS items,
        (SELECT COALESCE(JSON_AGG(d ORDER BY d.id), '[]') FROM deliveries d WHERE d.order_id = o.id) AS deliveries,
        (SELECT COALESCE(JSON_AGG(v ORDER BY v.id), '[]') FROM invoices v WHERE v.order_id = o.id) AS invoices,
        (SELECT COALESCE(JSON_AGG(y ORDER BY y.id), '[]')
          FROM payments y JOIN invoices v ON v.id = y.invoice_id WHERE v.order_id = o.id) AS payments
      FROM orders o JOIN customers c ON c.id = o.customer_id
      WHERE CARDINALITY($1::int[]) = 0 OR o.id = ANY($1)
      ORDER BY ARRAY_POSITION($1, o.id), o.order_date DESC, o.id DESC LIMIT $2`,
      [ids, ids.length || 5],
    );
    res.json({ source, orders: rows });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Could not load the graph" });
  }
});

const port = process.env.PORT || 3000;
app.listen(port, isProduction ? "0.0.0.0" : "localhost", (error) => {
  if (error) throw error;
  console.log(`Server on http://localhost:${port}`);
  console.log(`Models: ${providers.map(({ model }) => model).join(", backup ")}`);
});
