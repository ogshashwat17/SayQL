import { money } from "./format.js";

function Tile({ label, value }) {
  return (
    <div className="card tile">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

// Every bar shows its value, so the chart needs no axis or tooltip.
function Bars({ title, rows, format = String }) {
  const max = Math.max(...rows.map((row) => row.value), 1);
  return (
    <section className="card">
      <h3>{title}</h3>
      <dl className="bars">
        {rows.map(({ label, value }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              <span className="track">
                <span className="bar" style={{ width: `${(100 * value) / max}%` }} />
              </span>
              {format(value)}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export default function Dashboard({ data }) {
  return (
    <>
      <div className="tiles">
        <Tile label="Orders" value={data.orders} />
        <Tile label="Total sales" value={money(data.sales)} />
        <Tile label="Still to collect" value={money(data.outstanding)} />
        <Tile label="Overdue invoices" value={data.overdue} />
      </div>
      <div className="charts">
        <Bars title="Sales by month" rows={data.months} format={money} />
        <Bars title="Sales by category" rows={data.categories} format={money} />
        <Bars title="Deliveries by status" rows={data.deliveries} />
      </div>
    </>
  );
}
