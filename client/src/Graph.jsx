import { money, shortDate } from "./format.js";

const BOX = { width: 150, height: 46 };
const ROW = 54;
const STEP = 178;
const HEADINGS = ["Customer", "Order", "Products", "Delivery", "Invoice", "Payments"];
const TONES = { delivered: "good", paid: "good", shipped: "wait", pending: "wait", partial: "wait", returned: "bad", unpaid: "bad" };
const MARKS = { good: "✓", wait: "◷", bad: "!" };

const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

// One list of boxes per column.
function columnsFor(order) {
  return [
    [{ title: order.customer, detail: order.city }],
    [{ title: `Order ${order.id}`, detail: `${money(order.total)} · ${shortDate(order.order_date)}` }],
    order.items.map((i) => ({ title: i.name, detail: `Quantity ${i.quantity}` })),
    order.deliveries.map((d) => ({ title: d.courier, detail: d.status, tone: TONES[d.status] })),
    order.invoices.map((v) => ({ title: money(v.amount), detail: v.status, tone: TONES[v.status] })),
    order.payments.length
      ? order.payments.map((p) => ({ title: money(p.amount), detail: `${p.method} · ${shortDate(p.paid_on)}` }))
      : [{ title: "No payment yet", detail: "", empty: true }],
  ];
}

function Trail({ order }) {
  const columns = columnsFor(order);
  const height = Math.max(...columns.map((column) => column.length)) * ROW;
  const top = (column, i) => (height - column.length * ROW) / 2 + i * ROW + (ROW - BOX.height) / 2;
  const middle = (column, i) => top(column, i) + BOX.height / 2;

  return (
    <svg viewBox={`-1 0 ${STEP * 5 + BOX.width + 2} ${height}`} role="img" aria-label={`Order ${order.id} for ${order.customer}, from customer to payment`}>
      {columns.slice(1).flatMap((column, c) =>
        columns[c].flatMap((_, i) =>
          column.map((_, j) => {
            const x1 = c * STEP + BOX.width;
            const x2 = (c + 1) * STEP;
            const mid = (x1 + x2) / 2;
            const y1 = middle(columns[c], i);
            const y2 = middle(column, j);
            return <path key={`${c}-${i}-${j}`} className="edge" d={`M${x1} ${y1} C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`} />;
          }),
        ),
      )}
      {columns.flatMap((column, c) =>
        column.map((node, i) => (
          <g key={`${c}-${i}`} className={`node ${node.tone ?? ""} ${node.empty ? "empty" : ""}`} transform={`translate(${c * STEP} ${top(column, i)})`}>
            <title>{[node.title, node.detail].filter(Boolean).join(", ")}</title>
            <rect {...BOX} rx="8" />
            <text x="11" y={node.empty ? 27 : 19} className="title">{clip(node.title, 19)}</text>
            <text x="11" y="36">{node.tone ? `${MARKS[node.tone]} ${node.detail}` : node.detail}</text>
          </g>
        )),
      )}
    </svg>
  );
}

export default function Graph({ orders }) {
  return (
    <div className="scroll">
      <div className="graph">
        <div className="headings">{HEADINGS.map((name) => <span key={name}>{name}</span>)}</div>
        {orders.map((order) => <Trail key={order.id} order={order} />)}
      </div>
    </div>
  );
}
