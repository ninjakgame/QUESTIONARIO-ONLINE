const express = require("express"), fs = require("fs"), path = require("path");
const PORT = process.env.PORT || 3000;
const SENHA = process.env.ADMIN_SENHA || "admin123"; // troque via variável de ambiente

// Edite as perguntas aqui.
// tipo: "opcao" (escolha única), "multi" (várias escolhas) ou "texto" (resposta livre)
// dica: aparece para a pessoa depois que ela responde. exclusivo: opção que cancela as outras (multi).
const PERGUNTAS = [
  { id: "q1", tipo: "opcao", t: "Você já acreditou em uma notícia falsa (fake news) e só depois descobriu que era mentira?",
    ops: ["Sim, várias vezes", "Sim, uma vez", "Não que eu saiba", "Nunca"],
    dica: "Fake news costuma ter título alarmante e nenhuma fonte. Procure a mesma notícia em jornais conhecidos antes de acreditar." },
  { id: "q2", tipo: "opcao", t: "Você já compartilhou uma notícia sem verificar se ela era verdadeira?",
    ops: ["Sim, muitas vezes", "Algumas vezes", "Raramente", "Nunca"],
    dica: "Mensagens do tipo “compartilhe urgente” são um sinal de alerta. Se você não confirmou, não repasse." },
  { id: "q3", tipo: "opcao", t: "Você já caiu em algum golpe?",
    ops: ["Sim, e perdi dinheiro", "Sim, mas não perdi dinheiro", "Quase caí, mas percebi a tempo", "Nunca"],
    dica: "Golpistas criam urgência e pedem Pix, códigos ou dados. Parar e confirmar por outro canal já evita muitos golpes." },
  { id: "q4", tipo: "multi", t: "Quais tipos de golpe você já viu ou sofreu? (marque quantos quiser)", exclusivo: "Nenhum",
    ops: ["WhatsApp clonado ou número falso", "Pix ou falsa transferência", "Falso emprego ou investimento", "Link ou site falso", "Falsa ligação de banco ou central", "Compra online falsa", "Nenhum"],
    dica: "Nenhuma empresa séria pede senha, código de verificação ou Pix adiantado por mensagem." },
  { id: "q5", tipo: "opcao", t: "Onde você mais encontra fake news?",
    ops: ["WhatsApp", "Instagram", "TikTok", "Facebook", "YouTube", "X (Twitter)"],
    dica: "Grupos de mensagens são o caminho preferido das fake news, porque ninguém checa a origem." },
  { id: "q6", tipo: "opcao", t: "Como você costuma verificar se uma informação é verdadeira?",
    ops: ["Pesquiso em sites confiáveis", "Procuro agências de checagem", "Pergunto a conhecidos", "Não costumo verificar"],
    dica: "Agências de checagem, como Lupa, Aos Fatos e Fato ou Fake, ajudam a confirmar o que é verdade." },
  { id: "q7", tipo: "texto", t: "Quer contar o que aconteceu com você? (opcional, sem nomes nem dados pessoais)" }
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
      const base = { id: q.id, t: q.t, tipo: q.tipo };
      if (q.tipo === "texto")
        return { ...base, textos: rs.filter(r => r.a[q.id]).slice(-30).reverse().map(r => r.a[q.id]) };
      const c = Object.create(null); q.ops.forEach(o => c[o] = 0);
      rs.forEach(r => { const x = r.a[q.id]; (Array.isArray(x) ? x : [x]).forEach(v => { if (v in c) c[v]++; }); });
      return { ...base, contagem: c, respondentes: rs.filter(r => r.a[q.id] != null).length };
    }),
    recentes: rs.slice(-5).reverse().map(r => ({ ts: r.ts, v: r.a[PERGUNTAS[0].id] }))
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
  const a = {}, b = (req.body && req.body.a) || {}, erro = () => res.status(400).json({ erro: "Responda todas as perguntas obrigatórias." });
  for (const q of PERGUNTAS) {
    const v = b[q.id];
    if (q.tipo === "opcao") { if (!q.ops.includes(v)) return erro(); a[q.id] = v; }
    else if (q.tipo === "multi") {
      if (!Array.isArray(v) || !v.length || !v.every(x => q.ops.includes(x))) return erro();
      a[q.id] = [...new Set(v)];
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
