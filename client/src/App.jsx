import { useEffect, useState } from "react";
import Dashboard from "./Dashboard.jsx";
import Graph from "./Graph.jsx";

const EXAMPLES = [
  "Which delivered orders are unpaid?",
  "Which invoices are overdue?",
  "Who are the top 3 customers by spending?",
  "Which products sold the most units?",
];

const show = (value) => (value === null ? "-" : typeof value === "object" ? JSON.stringify(value) : String(value));

async function load(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} failed`);
  return res.json();
}

export default function App() {
  const [question, setQuestion] = useState("");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [overview, setOverview] = useState(null);
  const [graph, setGraph] = useState(null);

  const rows = data?.rows;
  const orderIds = [...new Set(rows?.map((row) => row.order_id).filter(Number.isInteger))];
  const ids = orderIds.join(",");

  useEffect(() => {
    load("/overview").then(setOverview, () => setOverview("error"));
  }, []);

  useEffect(() => {
    let current = true;
    const update = (value) => current && setGraph(value);
    load(`/graph?ids=${ids}`).then(update, () => update("error"));
    return () => {
      current = false;
    };
  }, [ids]);

  async function handleSubmit(e) {
    e.preventDefault();
    setLoading(true);
    setData(null);
    try {
      const res = await fetch("/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question }),
      });
      setData(await res.json());
    } catch {
      setData({ error: "Server not reachable" });
    } finally {
      setLoading(false);
    }
  }

  return (
    <main>
      <h1>SayQL</h1>
      <p className="muted">Don't know how to write a query? Just say it in plain English.</p>

      <form onSubmit={handleSubmit}>
        <input
          aria-label="Question"
          placeholder="Type a question"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
        />
        <button disabled={loading || !question.trim()}>{loading ? "Thinking..." : "Ask"}</button>
      </form>
      <div className="examples">
        {EXAMPLES.map((text) => (
          <button key={text} type="button" onClick={() => setQuestion(text)}>
            {text}
          </button>
        ))}
      </div>

      <div aria-live="polite">
        {data?.error && <p className="error">{data.error}</p>}
        {rows?.length === 0 && <p>No results</p>}
        {rows?.length > 0 && (
          <div className="scroll answer">
            <table>
              <thead>
                <tr>{Object.keys(rows[0]).map((name) => <th key={name}>{name.replaceAll("_", " ")}</th>)}</tr>
              </thead>
              <tbody>
                {rows.map((row, i) => (
                  <tr key={i}>{Object.entries(row).map(([name, value]) => <td key={name}>{show(value)}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data?.more && <p className="muted">There are more results. Only the first 100 are shown.</p>}
        {data?.sql && (
          <details>
            <summary>Show the SQL</summary>
            <pre>{data.sql}</pre>
          </details>
        )}
      </div>

      <h2>Business at a glance</h2>
      {overview === "error" && <p className="error">Could not load the dashboard</p>}
      {overview && overview !== "error" && <Dashboard data={overview} />}

      <h2>Order trail</h2>
      <p className="muted">
        {ids
          ? `Showing ${orderIds.length === 1 ? "the 1 order" : `all ${orderIds.length} orders`} from your answer.`
          : "The 5 latest orders. Ask about orders to see theirs here."}
      </p>
      {graph === "error" && <p className="error">Could not load the graph</p>}
      {Array.isArray(graph) && <Graph orders={graph} />}
    </main>
  );
}
