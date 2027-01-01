# SayQL

For people who have a question but don't know how to query. Ask a business question in plain English. An LLM turns it into SQL, the backend checks it, PostgreSQL runs it and the screen shows the rows.

`React → Express → LLM → SQL check → PostgreSQL → table on screen`

Needs Node.js 22.12+, PostgreSQL and an API key from NVIDIA or Groq.

## 1. Database

Uses PostgreSQL 17 installed on Windows. If it is stopped, start it from PowerShell opened as administrator:

```
Start-Service postgresql-x64-17
```

Then run these from this folder. Both ask for the `postgres` password chosen when PostgreSQL was installed. Replace `READONLY_PASSWORD` with a new password of your own (letters and numbers only, so it works inside the connection URL).

```
createdb -h localhost -U postgres contextgraph
psql -h localhost -U postgres -d contextgraph -v readonly_password=READONLY_PASSWORD -f schema.sql
```

To rebuild the sample data later, run the same `psql` command without the `-v` part. This deletes the tables and creates them again.

Tables: `customers`, `products`, `orders`, `order_items`, `deliveries`, `invoices`, `payments`.

## 2. Backend

Copy `server/.env.example` to `server/.env` if it is not there, and fill in:

| Name | Value |
| --- | --- |
| `AI_BASE_URL` | `https://integrate.api.nvidia.com/v1` for NVIDIA, or `https://api.groq.com/openai/v1` for Groq |
| `AI_API_KEY` | key from that provider |
| `AI_MODEL` | model ID from that provider, such as `nvidia/nemotron-3.5-lightning-30b-a3b` |
| `BACKUP_AI_BASE_URL`, `BACKUP_AI_API_KEY`, `BACKUP_AI_MODEL` | optional second provider, used when the main one fails |
| `DATABASE_URL` | `postgresql://readonly_user:READONLY_PASSWORD@localhost:5432/contextgraph` |

```
cd server
npm install
npm start
```

## 3. Frontend

In a second terminal:

```
cd client
npm install
npm run dev
```

## 4. Accuracy

With the backend running, `npm run eval` in `server` asks 56 questions (26 basic, 30 hard), compares each answer with a hand-written query in `eval.js`, and prints the score. Use `npm run eval -- hard` or `npm run eval -- basic` for one group. It takes a few minutes if the AI provider limits how fast you can ask.

## 5. Deploy

The app runs on Render and the database on Neon. `render.yaml` holds the Render settings.

1. Create a Neon project, then load the tables with its connection string:
   `psql "NEON_CONNECTION_STRING" -v readonly_password=LONG_PASSWORD -f schema.sql`
2. Push this folder to GitHub. `.env` is ignored and must stay out.
3. In Render, choose New, then Blueprint, and pick the repository. Enter the same Groq key for `AI_API_KEY` and `BACKUP_AI_API_KEY`, and `DATABASE_URL`, where the last one uses `readonly_user`, not the Neon owner.

The hosted site uses three free Groq models, because NVIDIA's free API may only be used for internal testing. In production each visitor can ask 8 questions a minute, everyone together 30, and repeated questions are answered from memory for an hour.

## Safety

- Only a single read query (`SELECT` or `WITH`) is accepted, and PostgreSQL itself refuses more than one statement.
- The database user can only read, and queries run in a read-only transaction.
- Queries stop after 5 seconds and return at most 100 rows.
- A query that fails is rewritten and tried again, up to 3 times in total.
