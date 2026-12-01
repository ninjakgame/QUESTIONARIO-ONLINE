const express = require("express"), fs = require("fs"), path = require("path");
const PORT = process.env.PORT || 3000;
const SENHA = process.env.ADMIN_SENHA || "admin123"; // troque via variável de ambiente

// Edite as perguntas aqui. tipo: "opcao" (escolha única) ou "texto" (resposta livre)
const PERGUNTAS = [
  { id: "q1", t: "Você ja sofreu algum golpe?", tipo: "opcao", ops: ["Sim", "Não"] },
  { id: "q2", t: "Com que frequencia você utiliza as lojas virtuais?", tipo: "opcao", ops: ["Todo dia", "Toda semana", "Todo mês", "Raramente"] },
  { id: "q3", t: "Você recomendaria para um amigo?", tipo: "opcao", ops: ["Sim", "Talvez", "Não"] },
  { id: "q4", t: "Deixe um comentário ou sugestão (opcional)", tipo: "texto" }
];

// Armazenamento: MongoDB se MONGODB_URI existir; senão arquivo respostas.json
let col = null, mem = [];
const arq = path.join(__dirname, "respostas.json");
async function iniciar() {
  if (process.env.MONGODB_URI) {
    const { MongoClient } = require("mongodb");
    const c = await MongoClient.connect(process.env.MONGODB_URI);
    col = c.db().collection("respostas");
  } else if (fs.existsSync(arq)) mem = JSON.parse(fs.readFileSync(arq, "utf8"));
}
const todas = async () => col ? col.find({}, { projection: { _id: 0 } }).sort({ ts: 1 }).toArray() : mem;
async function salvar(r) {
  if (col) await col.insertOne({ ...r });
  else { mem.push(r); fs.writeFileSync(arq, JSON.stringify(mem)); }
}

function resumo(rs) {
  return {
    total: rs.length,
    perguntas: PERGUNTAS.map(q => {
      if (q.tipo === "opcao") {
        const c = {}; q.ops.forEach(o => c[o] = 0);
        rs.forEach(r => { const x = r.a[q.id]; if (x in c) c[x]++; });
        return { id: q.id, t: q.t, tipo: q.tipo, contagem: c };
      }
      return { id: q.id, t: q.t, tipo: q.tipo, textos: rs.filter(r => r.a[q.id]).slice(-30).reverse().map(r => r.a[q.id]) };
    }),
    recentes: rs.slice(-5).reverse().map(r => ({ ts: r.ts, q1: r.a.q1 }))
  };
}

const app = express();
app.set("trust proxy", 1);
app.use(express.json({ limit: "20kb" }));

function auth(req, res, next) {
  const d = Buffer.from((req.headers.authorization || "").split(" ")[1] || "", "base64").toString();
  if (d.slice(d.indexOf(":") + 1) === SENHA) return next();
  res.set("WWW-Authenticate", 'Basic realm="Painel"').status(401).send("Acesso restrito");
}

// Limite simples por IP: 20 envios por hora
const envios = new Map();
function limite(req, res, next) {
  const agora = Date.now(), l = (envios.get(req.ip) || []).filter(t => agora - t < 3600000);
  if (l.length >= 20) return res.status(429).json({ erro: "Muitas tentativas. Tente mais tarde." });
  l.push(agora); envios.set(req.ip, l); next();
}

const clientes = [];
async function transmitir() {
  const msg = `data: ${JSON.stringify(resumo(await todas()))}\n\n`;
  clientes.forEach(c => c.write(msg));
}

app.get("/api/perguntas", (req, res) => res.json(PERGUNTAS));

app.post("/api/responder", limite, async (req, res) => {
  const a = {}, b = (req.body && req.body.a) || {};
  for (const q of PERGUNTAS) {
    const v = b[q.id];
    if (q.tipo === "opcao") {
      if (!q.ops.includes(v)) return res.status(400).json({ erro: "Responda todas as perguntas de escolha." });
      a[q.id] = v;
    } else if (typeof v === "string" && v.trim()) a[q.id] = v.trim().slice(0, 500);
  }
  await salvar({ a, ts: Date.now() });
  transmitir();
  res.json({ ok: true });
});

app.get("/api/resultados", auth, async (req, res) => res.json(resumo(await todas())));

app.get("/api/stream", auth, async (req, res) => {
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  res.flushHeaders();
  clientes.push(res);
  res.write(`data: ${JSON.stringify(resumo(await todas()))}\n\n`);
  const hb = setInterval(() => res.write(": ping\n\n"), 25000);
  req.on("close", () => { clearInterval(hb); clientes.splice(clientes.indexOf(res), 1); });
});

app.get("/admin", auth, (req, res) => res.sendFile(path.join(__dirname, "private", "admin.html")));
app.use(express.static(path.join(__dirname, "public")));

iniciar().then(() => app.listen(PORT, () => console.log("Rodando na porta " + PORT)))
  .catch(e => { console.error("Falha ao iniciar:", e.message); process.exit(1); });

   //mongodb+srv://girlanesbn_db_user:8Bx32SZ6wGhFY7ce@bancodevotacao.d3uoute.mongodb.net/