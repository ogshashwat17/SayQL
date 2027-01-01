// Asks questions, compares each answer with a hand-written query, and reports accuracy.
// Start the server first, then: npm run eval
// To ask only one group: npm run eval -- basic, or npm run eval -- hard
import pg from "pg";

// Each query returns one column. One column of the app's answer must hold exactly the same values,
// in any order. Extra columns in the answer are fine.
const basic = [
  ["How many orders are there?", "SELECT COUNT(*) FROM orders"],
  ["What are the total sales?", "SELECT SUM(total) FROM orders"],
  ["List customers from Mumbai", "SELECT name FROM customers WHERE city = 'Mumbai'"],
  ["Which products cost more than 3000?", "SELECT name FROM products WHERE price > 3000"],
  ["How many orders were placed in October 2026?", "SELECT COUNT(*) FROM orders WHERE order_date BETWEEN '2026-10-01' AND '2026-10-31'"],
  ["Which orders are still pending delivery?", "SELECT order_id FROM deliveries WHERE status = 'pending'"],
  ["Which orders were returned?", "SELECT order_id FROM deliveries WHERE status = 'returned'"],
  ["Which delivered orders have an unpaid or partially paid invoice?", "SELECT d.order_id FROM deliveries d JOIN invoices v USING (order_id) WHERE d.status = 'delivered' AND v.status <> 'paid'"],
  ["What is the total outstanding balance across all invoices?", "SELECT (SELECT SUM(amount) FROM invoices) - (SELECT SUM(amount) FROM payments)"],
  ["How many invoices are overdue?", "SELECT COUNT(*) FROM invoices WHERE status <> 'paid' AND due_on < CURRENT_DATE"],
  ["Which customers have never placed an order?", "SELECT name FROM customers WHERE id NOT IN (SELECT customer_id FROM orders)"],
  ["Which products have never been sold?", "SELECT name FROM products WHERE id NOT IN (SELECT product_id FROM order_items)"],
  ["Which customer has spent the most, based on order totals?", "SELECT c.name FROM customers c JOIN orders o ON o.customer_id = c.id GROUP BY c.id ORDER BY SUM(o.total) DESC LIMIT 1"],
  ["Total sales for each city", "SELECT SUM(o.total) FROM orders o JOIN customers c ON c.id = o.customer_id GROUP BY c.city"],
  ["How many units of each product were sold? Only include products that were sold.", "SELECT SUM(quantity) FROM order_items GROUP BY product_id"],
  ["Which product category brought in the most money?", "SELECT p.category FROM order_items i JOIN products p ON p.id = i.product_id GROUP BY 1 ORDER BY SUM(i.quantity * i.unit_price) DESC LIMIT 1"],
  ["How much money was received through UPI?", "SELECT SUM(amount) FROM payments WHERE method = 'UPI'"],
  ["Which invoices were paid in more than one payment?", "SELECT invoice_id FROM payments GROUP BY 1 HAVING COUNT(*) > 1"],
  ["What is the average order value?", "SELECT AVG(total) FROM orders"],
  ["Which courier handled the most deliveries?", "SELECT courier FROM deliveries GROUP BY 1 ORDER BY COUNT(*) DESC LIMIT 1"],
  ["Which customers bought an Office Chair?", "SELECT DISTINCT c.name FROM customers c JOIN orders o ON o.customer_id = c.id JOIN order_items i ON i.order_id = o.id JOIN products p ON p.id = i.product_id WHERE p.name = 'Office Chair'"],
  ["Which month had the highest sales? Show that month's sales amount.", "SELECT SUM(total) FROM orders GROUP BY DATE_TRUNC('month', order_date) ORDER BY 1 DESC LIMIT 1"],
  ["Which customers placed more than 4 orders?", "SELECT c.name FROM customers c JOIN orders o ON o.customer_id = c.id GROUP BY c.id HAVING COUNT(*) > 4"],
  ["what are the last 10 order and first 10 order compare them", "(SELECT id FROM orders ORDER BY order_date, id LIMIT 10) UNION ALL (SELECT id FROM orders ORDER BY order_date DESC, id DESC LIMIT 10)"],
  ["Compare the 3 cheapest and 3 most expensive products", "(SELECT name FROM products ORDER BY price LIMIT 3) UNION ALL (SELECT name FROM products ORDER BY price DESC LIMIT 3)"],
  ["Which orders are above 50000?", "SELECT id FROM orders WHERE total > 50000"],
];

const hard = [
  ["Which customers placed an order in every month from August to October 2026?", "SELECT c.name FROM customers c JOIN orders o ON o.customer_id = c.id WHERE o.order_date BETWEEN '2026-08-01' AND '2026-10-31' GROUP BY c.id HAVING COUNT(DISTINCT DATE_TRUNC('month', o.order_date)) = 3"],
  ["For each city, who is the customer that spent the most?", "SELECT DISTINCT ON (c.city) c.name FROM customers c JOIN orders o ON o.customer_id = c.id GROUP BY c.id ORDER BY c.city, SUM(o.total) DESC"],
  ["Show each month's sales and the percentage change from the month before", "SELECT SUM(total) FROM orders GROUP BY DATE_TRUNC('month', order_date)"],
  ["Which products were bought by customers from at least 8 different cities?", "SELECT p.name FROM products p JOIN order_items i ON i.product_id = p.id JOIN orders o ON o.id = i.order_id JOIN customers c ON c.id = o.customer_id GROUP BY p.id HAVING COUNT(DISTINCT c.city) >= 8"],
  ["What is the median order value?", "SELECT PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY total) FROM orders"],
  ["Which customers have ordered and have fully paid every one of their invoices?", "SELECT c.name FROM customers c JOIN orders o ON o.customer_id = c.id JOIN invoices v ON v.order_id = o.id GROUP BY c.id HAVING BOOL_AND(v.status = 'paid')"],
  ["Which pair of products appears together in the most orders, and in how many orders? Show one pair.", "SELECT COUNT(*) FROM order_items a JOIN order_items b ON a.order_id = b.order_id AND a.product_id < b.product_id GROUP BY a.product_id, b.product_id ORDER BY 1 DESC LIMIT 1"],
  ["What is the average number of days from shipping to delivery for each courier, including returned deliveries, rounded to 2 decimals?", "SELECT ROUND(AVG(delivered_on - shipped_on), 2) FROM deliveries WHERE delivered_on IS NOT NULL GROUP BY courier"],
  ["Show the running total of sales month by month", "SELECT SUM(SUM(total)) OVER (ORDER BY DATE_TRUNC('month', order_date)) FROM orders GROUP BY DATE_TRUNC('month', order_date)"],
  ["Which customers' second order was worth more than their first order?", "SELECT c.name FROM customers c JOIN (SELECT customer_id, total, ROW_NUMBER() OVER w AS n, LAG(total) OVER w AS before FROM orders WINDOW w AS (PARTITION BY customer_id ORDER BY order_date, id)) o ON o.customer_id = c.id WHERE o.n = 2 AND o.total > o.before"],
  ["What is the longest gap in days between two consecutive orders by the same customer? Show only the number of days.", "SELECT MAX(gap) FROM (SELECT order_date - LAG(order_date) OVER (PARTITION BY customer_id ORDER BY order_date, id) AS gap FROM orders) g"],
  ["Which orders contain only Electronics products?", "SELECT i.order_id FROM order_items i JOIN products p ON p.id = i.product_id GROUP BY i.order_id HAVING BOOL_AND(p.category = 'Electronics')"],
  ["Which customers have bought both a Laptop Backpack and a Water Bottle, counting all their orders together?", "SELECT c.name FROM customers c JOIN orders o ON o.customer_id = c.id JOIN order_items i ON i.order_id = o.id JOIN products p ON p.id = i.product_id WHERE p.name IN ('Laptop Backpack', 'Water Bottle') GROUP BY c.id HAVING COUNT(DISTINCT p.id) = 2"],
  ["How much money is overdue in total, after subtracting what was already paid on those invoices?", "SELECT SUM(v.amount - COALESCE((SELECT SUM(amount) FROM payments WHERE invoice_id = v.id), 0)) FROM invoices v WHERE v.status <> 'paid' AND v.due_on < CURRENT_DATE"],
  ["Group orders by value into under 2000, 2000 to 10000, and above 10000, and count the orders in each group", "SELECT COUNT(*) FROM orders GROUP BY CASE WHEN total < 2000 THEN 1 WHEN total <= 10000 THEN 2 ELSE 3 END"],
  ["How many orders were placed on each day of the week?", "SELECT COUNT(*) FROM orders GROUP BY EXTRACT(DOW FROM order_date)"],
  ["Which customers ordered before October 2026 but not since 1 October 2026?", "SELECT c.name FROM customers c JOIN orders o ON o.customer_id = c.id GROUP BY c.id HAVING MAX(o.order_date) < '2026-10-01'"],
  ["For each customer who has ordered, list the different products they bought in one cell, separated by a semicolon and a space", "SELECT DISTINCT c.name FROM customers c JOIN orders o ON o.customer_id = c.id"],
  ["What share of total sales does each product category have, as a percentage rounded to 2 decimals?", "SELECT ROUND(100 * SUM(i.quantity * i.unit_price) / SUM(SUM(i.quantity * i.unit_price)) OVER (), 2) FROM order_items i JOIN products p ON p.id = i.product_id GROUP BY p.category"],
  ["Which customers have paid less than half of their total invoiced amount?", "SELECT c.name FROM customers c JOIN orders o ON o.customer_id = c.id JOIN invoices v ON v.order_id = o.id LEFT JOIN (SELECT invoice_id, SUM(amount) AS paid FROM payments GROUP BY 1) y ON y.invoice_id = v.id GROUP BY c.id HAVING COALESCE(SUM(y.paid), 0) < SUM(v.amount) / 2"],
  ["wich custmer spend the most in novmber 2026", "SELECT c.name FROM customers c JOIN orders o ON o.customer_id = c.id WHERE o.order_date BETWEEN '2026-11-01' AND '2026-11-30' GROUP BY c.id ORDER BY SUM(o.total) DESC LIMIT 1"],
  ["Kis sheher se sabse zyada sales hui?", "SELECT c.city FROM customers c JOIN orders o ON o.customer_id = c.id GROUP BY 1 ORDER BY SUM(o.total) DESC LIMIT 1"],
  ["Compare the average order value of customers in Delhi and customers in Mumbai", "SELECT AVG(o.total) FROM orders o JOIN customers c ON c.id = o.customer_id WHERE c.city IN ('Delhi', 'Mumbai') GROUP BY c.city"],
  ["For each customer who has ordered, show their total order value and how many units they bought", "SELECT SUM(total) FROM orders GROUP BY customer_id"],
  ["For each month invoices were issued, show the total invoiced and the total paid so far on those invoices", "SELECT SUM(amount) FROM invoices GROUP BY DATE_TRUNC('month', issued_on)"],
  ["Show total sales and total units sold for each month", "SELECT SUM(total) FROM orders GROUP BY DATE_TRUNC('month', order_date)"],
  ["For each courier, show the total value of the orders they handled and the number of units they carried", "SELECT SUM(o.total) FROM orders o JOIN deliveries d ON d.order_id = o.id GROUP BY d.courier"],
  ["For each city, show the average order value and the average number of units per order", "SELECT AVG(o.total) FROM orders o JOIN customers c ON c.id = o.customer_id GROUP BY c.city"],
  ["For each city, show total invoiced, total paid and the balance left", "SELECT SUM(v.amount) FROM invoices v JOIN orders o ON o.id = v.order_id JOIN customers c ON c.id = o.customer_id GROUP BY c.city"],
  ["Show the 3 biggest orders of each month", "SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY DATE_TRUNC('month', order_date) ORDER BY total DESC) AS n FROM orders) t WHERE n <= 3"],
];

const groups = { basic, hard };
const cases = groups[process.argv[2]] ?? [...basic, ...hard];

// Numbers may differ by rounding to two decimals.
function matches(actual, expected) {
  if (actual === null || typeof actual === "boolean") return false;
  const a = Number(actual);
  const b = Number(expected);
  return Number.isNaN(a) || Number.isNaN(b) ? actual === expected : Math.abs(a - b) < 0.01;
}

function isCorrect(rows, expected) {
  if (rows?.length !== expected.length) return false;
  if (!rows.length) return true;
  return Object.keys(rows[0]).some((column) => {
    const left = rows.map((row) => row[column]);
    return expected.every((value) => {
      const i = left.findIndex((cell) => matches(cell, value));
      if (i !== -1) left.splice(i, 1);
      return i !== -1;
    });
  });
}

async function ask(question) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`http://localhost:${process.env.PORT || 3000}/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question }),
    });
    if (res.status !== 429 || attempt === 5) return res.json();
    await new Promise((resolve) => setTimeout(resolve, 15000));
  }
}

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
let correct = 0;
const answeredBy = {};
for (const [question, sql] of cases) {
  const expected = (await db.query({ text: sql, rowMode: "array" })).rows.map((row) => row[0]);
  const data = await ask(question);
  if (data.model) answeredBy[data.model] = (answeredBy[data.model] ?? 0) + 1;
  const ok = isCorrect(data.rows, expected);
  if (ok) correct++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${question}`);
  if (!ok) {
    console.log(`      expected ${JSON.stringify(expected)}, got ${JSON.stringify(data.rows ?? data.error)}`);
    if (data.sql) console.log(`      ${data.sql.replace(/\s+/g, " ")}`);
  }
}
await db.end();
console.log(`\nAccuracy: ${correct}/${cases.length} (${Math.round((100 * correct) / cases.length)}%)`);
console.log("Answered by:", answeredBy);
