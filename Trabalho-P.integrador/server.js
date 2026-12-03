const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { promisify } = require("node:util");
const express = require("express");
const nodemailer = require("nodemailer");
const { DatabaseSync } = require("node:sqlite");

const app = express();
const port = Number(process.env.PORT) || 3000;
const pastaPublica = path.join(__dirname, "public");
const pastaDados = process.env.DATA_DIR || path.join(__dirname, "data");
const arquivoBanco = process.env.DB_PATH || path.join(pastaDados, "conecta.db");
const derivarSenha = promisify(crypto.scrypt);
const paginas = new Set([
  "cadastro.html",
  "chat.html",
  "conta.html",
  "empregado.html",
  "empresa.html",
  "escolha.html",
  "filtros.html",
  "index.html",
  "login.html",
  "mensagem-enviada.html",
  "perfil-empregado.html",
  "perfil-empresa.html",
  "perfil.html",
  "recomendacoes.html",
  "recuperar.html",
  "redefinir.html",
]);
const paginasPublicas = new Set([
  "index.html",
  "cadastro.html",
  "login.html",
  "recuperar.html",
  "redefinir.html",
]);

fs.mkdirSync(path.dirname(arquivoBanco), { recursive: true });
fs.mkdirSync(pastaDados, { recursive: true });

const arquivoChave = path.join(pastaDados, "chave-sessao");
let chaveSessao;
try {
  chaveSessao = fs.readFileSync(arquivoChave);
} catch (erro) {
  if (erro.code !== "ENOENT") throw erro;
  chaveSessao = crypto.randomBytes(48);
  fs.writeFileSync(arquivoChave, chaveSessao, { flag: "wx", mode: 0o600 });
}

const banco = new DatabaseSync(arquivoBanco);
banco.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS usuarios (
    id INTEGER PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    senha_hash TEXT NOT NULL,
    senha_salt TEXT NOT NULL,
    tipo TEXT CHECK (tipo IN ('empregado', 'empresa')),
    versao_sessao INTEGER NOT NULL DEFAULT 0,
    criado_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS perfis (
    usuario_id INTEGER PRIMARY KEY REFERENCES usuarios(id) ON DELETE CASCADE,
    nome TEXT NOT NULL,
    area TEXT NOT NULL,
    localizacao TEXT NOT NULL DEFAULT '',
    disponibilidade TEXT NOT NULL DEFAULT '',
    tamanho_equipe TEXT NOT NULL DEFAULT '',
    interesses TEXT NOT NULL DEFAULT '',
    sobre TEXT NOT NULL DEFAULT '',
    atualizado_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS conversas (
    id INTEGER PRIMARY KEY,
    usuario_menor INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    usuario_maior INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    criada_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (usuario_menor, usuario_maior),
    CHECK (usuario_menor < usuario_maior)
  );
  CREATE TABLE IF NOT EXISTS mensagens (
    id INTEGER PRIMARY KEY,
    conversa_id INTEGER NOT NULL REFERENCES conversas(id) ON DELETE CASCADE,
    remetente_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    conteudo TEXT NOT NULL,
    criada_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS redefinicoes (
    usuario_id INTEGER PRIMARY KEY REFERENCES usuarios(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL,
    expira_em INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS limites_tentativas (
    chave TEXT PRIMARY KEY,
    inicio INTEGER NOT NULL,
    total INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS mensagens_conversa_id ON mensagens(conversa_id, id);
  CREATE INDEX IF NOT EXISTS perfis_area ON perfis(area);
`);

app.use(express.urlencoded({ extended: false, limit: "16kb" }));
app.use(express.json({ limit: "16kb" }));

function criarAssinatura(conteudo) {
  return crypto.createHmac("sha256", chaveSessao).update(conteudo).digest("base64url");
}

function buscarCookie(request, nome) {
  return (request.headers.cookie || "").split("; ")
    .find((parte) => parte.startsWith(`${nome}=`))
    ?.slice(nome.length + 1);
}

function criarTokenCsrf() {
  const expiraEm = (Date.now() + 60 * 60 * 1000).toString(36);
  const nonce = crypto.randomBytes(32).toString("base64url");
  const conteudo = `${expiraEm}.${nonce}`;
  return `${conteudo}.${criarAssinatura(`csrf:${conteudo}`)}`;
}

function validarTokenCsrf(token) {
  if (typeof token !== "string") return false;
  const partes = token.split(".");
  if (partes.length !== 3) return false;
  const [expiraTexto, nonce, assinatura] = partes;
  const expiraEm = Number.parseInt(expiraTexto, 36);
  if (!Number.isSafeInteger(expiraEm) || expiraEm <= Date.now()
      || expiraEm > Date.now() + 60 * 60 * 1000 + 1000 || !nonce || !assinatura) {
    return false;
  }
  const esperada = Buffer.from(criarAssinatura(`csrf:${expiraTexto}.${nonce}`));
  const recebida = Buffer.from(assinatura);
  return esperada.length === recebida.length && crypto.timingSafeEqual(esperada, recebida);
}

function limitarTentativas(nome, janela, limiteIp, limiteEmail) {
  return (request, response, next) => {
    const agora = Date.now();
    const email = String(request.body.email || "").trim().toLowerCase();
    const alvos = [
      { valor: `${nome}:ip:${request.ip}`, limite: limiteIp },
    ];
    if (email) alvos.push({ valor: `${nome}:email:${email}`, limite: limiteEmail });

    banco.prepare("DELETE FROM limites_tentativas WHERE inicio < ?").run(agora - 24 * 60 * 60 * 1000);
    const estados = alvos.map((alvo) => {
      const chave = crypto.createHmac("sha256", chaveSessao).update(alvo.valor).digest("hex");
      return {
        ...alvo,
        chave,
        estado: banco.prepare("SELECT inicio, total FROM limites_tentativas WHERE chave = ?").get(chave),
      };
    });
    const bloqueio = estados.find(({ estado, limite }) => (
      estado && agora - estado.inicio < janela && estado.total >= limite
    ));
    if (bloqueio) {
      const espera = Math.max(1, Math.ceil((janela - (agora - bloqueio.estado.inicio)) / 1000));
      response.setHeader("Retry-After", String(espera));
      response.status(429).json({ erro: "Muitas tentativas. Aguarde antes de tentar novamente." });
      return;
    }

    for (const alvo of estados) {
      if (!alvo.estado || agora - alvo.estado.inicio >= janela) {
        banco.prepare(`
          INSERT INTO limites_tentativas (chave, inicio, total) VALUES (?, ?, 1)
          ON CONFLICT(chave) DO UPDATE SET inicio = excluded.inicio, total = 1
        `).run(alvo.chave, agora);
      } else {
        banco.prepare("UPDATE limites_tentativas SET total = total + 1 WHERE chave = ?")
          .run(alvo.chave);
      }
    }
    next();
  };
}

function definirSessao(response, usuarioId) {
  const usuario = banco.prepare("SELECT versao_sessao FROM usuarios WHERE id = ?").get(usuarioId);
  const dados = Buffer.from(JSON.stringify({
    usuarioId,
    versaoSessao: usuario.versao_sessao,
    expiraEm: Date.now() + 7 * 24 * 60 * 60 * 1000,
  })).toString("base64url");
  const token = `${dados}.${criarAssinatura(dados)}`;
  const seguro = process.env.NODE_ENV === "production" ? "; Secure" : "";
  response.setHeader(
    "Set-Cookie",
    `conecta_sessao=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800${seguro}`,
  );
}

function limparSessao(response) {
  const seguro = process.env.NODE_ENV === "production" ? "; Secure" : "";
  response.setHeader(
    "Set-Cookie",
    `conecta_sessao=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${seguro}`,
  );
}

function exigirUsuario(request, response, next) {
  if (!request.usuario) {
    response.status(401).json({ erro: "Entre na sua conta para continuar." });
    return;
  }
  next();
}

function validarEmail(email) {
  return typeof email === "string"
    && email.length <= 254
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function buscarPerfil(usuarioId) {
  return banco.prepare(`
    SELECT u.id, u.email, u.tipo, p.nome, p.area, p.localizacao,
      p.disponibilidade, p.tamanho_equipe, p.interesses, p.sobre, p.atualizado_em
    FROM usuarios u
    LEFT JOIN perfis p ON p.usuario_id = u.id
    WHERE u.id = ?
  `).get(usuarioId);
}

function erroValidacao(response, mensagem) {
  response.status(400).json({ erro: mensagem });
}

function tratarAssincrono(acao) {
  return (request, response, next) => {
    Promise.resolve(acao(request, response, next)).catch(next);
  };
}

app.use((request, _response, next) => {
  const valor = buscarCookie(request, "conecta_sessao");

  if (valor) {
    const [dados, assinatura] = valor.split(".");
    if (dados && assinatura) {
      const esperada = Buffer.from(criarAssinatura(dados));
      const recebida = Buffer.from(assinatura);
      if (esperada.length === recebida.length && crypto.timingSafeEqual(esperada, recebida)) {
        try {
          const sessao = JSON.parse(Buffer.from(dados, "base64url").toString("utf8"));
          if (sessao.expiraEm > Date.now()) {
            const usuario = banco.prepare(
              "SELECT id, email, tipo, versao_sessao FROM usuarios WHERE id = ?",
            ).get(sessao.usuarioId);
            if (usuario && usuario.versao_sessao === sessao.versaoSessao) request.usuario = usuario;
          }
        } catch (erro) {
          if (!(erro instanceof SyntaxError)) throw erro;
        }
      }
    }
  }
  next();
});

app.use((request, response, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return next();
  const cookie = buscarCookie(request, "conecta_csrf");
  const cabecalho = request.get("X-CSRF-Token");
  const cookieBuffer = Buffer.from(cookie || "");
  const cabecalhoBuffer = Buffer.from(cabecalho || "");
  const iguais = cookieBuffer.length === cabecalhoBuffer.length
    && crypto.timingSafeEqual(cookieBuffer, cabecalhoBuffer);
  if (!iguais || !validarTokenCsrf(cabecalho)) {
    response.status(403).json({ erro: "A validação de segurança falhou. Atualize a página e tente novamente." });
    return;
  }
  next();
});

app.get("/api/csrf", (_request, response) => {
  const token = criarTokenCsrf();
  const seguro = process.env.NODE_ENV === "production" ? "; Secure" : "";
  response.setHeader(
    "Set-Cookie",
    `conecta_csrf=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600${seguro}`,
  );
  response.json({ token });
});

app.post("/api/cadastro", limitarTentativas("cadastro", 60 * 60 * 1000, 10, 3), tratarAssincrono(async (request, response) => {
  const email = String(request.body.email || "").trim().toLowerCase();
  const senha = String(request.body.senha || "");
  if (!validarEmail(email)) return erroValidacao(response, "Informe um e-mail válido.");
  if (senha.length < 8 || senha.length > 128) {
    return erroValidacao(response, "A senha deve ter entre 8 e 128 caracteres.");
  }

  const sal = crypto.randomBytes(16).toString("hex");
  const hash = (await derivarSenha(senha, sal, 64)).toString("hex");
  try {
    const resultado = banco.prepare(
      "INSERT INTO usuarios (email, senha_hash, senha_salt) VALUES (?, ?, ?)",
    ).run(email, hash, sal);
    definirSessao(response, Number(resultado.lastInsertRowid));
    response.status(201).json({ proximo: "/escolha.html" });
  } catch (erro) {
    if (erro.message.includes("UNIQUE constraint failed: usuarios.email")) {
      return response.status(409).json({ erro: "Já existe uma conta com este e-mail." });
    }
    throw erro;
  }
}));

app.post("/api/login", limitarTentativas("login", 15 * 60 * 1000, 40, 10), tratarAssincrono(async (request, response) => {
  const email = String(request.body.email || "").trim().toLowerCase();
  const senha = String(request.body.senha || "");
  const usuario = banco.prepare(
    "SELECT id, senha_hash, senha_salt, tipo FROM usuarios WHERE email = ?",
  ).get(email);

  if (!usuario) return response.status(401).json({ erro: "E-mail ou senha incorretos." });
  const hash = await derivarSenha(senha, usuario.senha_salt, 64);
  if (!crypto.timingSafeEqual(hash, Buffer.from(usuario.senha_hash, "hex"))) {
    return response.status(401).json({ erro: "E-mail ou senha incorretos." });
  }

  definirSessao(response, usuario.id);
  const perfil = buscarPerfil(usuario.id);
  const destino = !usuario.tipo
    ? "/escolha.html"
    : !perfil.nome
      ? usuario.tipo === "empresa" ? "/perfil-empresa.html" : "/perfil-empregado.html"
      : usuario.tipo === "empresa" ? "/empresa.html" : "/empregado.html";
  response.json({ proximo: destino });
}));

app.post("/api/sair", exigirUsuario, (request, response) => {
  banco.prepare("UPDATE usuarios SET versao_sessao = versao_sessao + 1 WHERE id = ?")
    .run(request.usuario.id);
  limparSessao(response);
  response.json({ proximo: "/index.html" });
});

app.get("/api/eu", (request, response) => {
  response.json(request.usuario ? buscarPerfil(request.usuario.id) : null);
});

app.get("/api/conta/exportar", exigirUsuario, (request, response) => {
  const usuario = banco.prepare(
    "SELECT email, tipo, criado_em FROM usuarios WHERE id = ?",
  ).get(request.usuario.id);
  const perfil = banco.prepare(`
    SELECT nome, area, localizacao, disponibilidade, tamanho_equipe, interesses, sobre, atualizado_em
    FROM perfis WHERE usuario_id = ?
  `).get(request.usuario.id) || null;
  const mensagens = banco.prepare(`
    SELECT c.id AS conversa_id, p.nome AS contato,
      m.remetente_id = ? AS enviada_por_mim, m.conteudo, m.criada_em
    FROM conversas c
    JOIN usuarios outro ON outro.id = CASE
      WHEN c.usuario_menor = ? THEN c.usuario_maior ELSE c.usuario_menor END
    JOIN perfis p ON p.usuario_id = outro.id
    JOIN mensagens m ON m.conversa_id = c.id
    WHERE c.usuario_menor = ? OR c.usuario_maior = ?
    ORDER BY c.id, m.id
  `).all(request.usuario.id, request.usuario.id, request.usuario.id, request.usuario.id);

  response.attachment("conecta-dados.json").json({
    exportado_em: new Date().toISOString(),
    usuario,
    perfil,
    mensagens,
  });
});

app.post("/api/conta/excluir", exigirUsuario, tratarAssincrono(async (request, response) => {
  if (request.body.confirmacao !== "EXCLUIR") {
    return erroValidacao(response, "Digite EXCLUIR para confirmar a exclusão da conta.");
  }
  const usuario = banco.prepare(
    "SELECT senha_hash, senha_salt FROM usuarios WHERE id = ?",
  ).get(request.usuario.id);
  const senha = String(request.body.senha || "");
  const hash = await derivarSenha(senha, usuario.senha_salt, 64);
  if (!crypto.timingSafeEqual(hash, Buffer.from(usuario.senha_hash, "hex"))) {
    return response.status(401).json({ erro: "A senha informada está incorreta." });
  }
  banco.prepare("DELETE FROM usuarios WHERE id = ?").run(request.usuario.id);
  limparSessao(response);
  response.json({ proximo: "/index.html" });
}));

app.post("/api/tipo", exigirUsuario, (request, response) => {
  const tipo = request.body.tipo;
  if (!["empregado", "empresa"].includes(tipo)) {
    return erroValidacao(response, "Escolha um tipo de perfil válido.");
  }
  banco.prepare("UPDATE usuarios SET tipo = ? WHERE id = ?").run(tipo, request.usuario.id);
  banco.prepare("DELETE FROM perfis WHERE usuario_id = ?").run(request.usuario.id);
  response.json({ proximo: tipo === "empresa" ? "/perfil-empresa.html" : "/perfil-empregado.html" });
});

app.post("/api/perfil", exigirUsuario, (request, response) => {
  const tipo = request.usuario.tipo;
  if (!tipo) return response.status(409).json({ erro: "Escolha primeiro o tipo do seu perfil." });
  const campos = {
    nome: String(request.body.nome || "").trim(),
    area: String(request.body.area || "").trim(),
    localizacao: String(request.body.localizacao || "").trim(),
    disponibilidade: String(request.body.disponibilidade || "").trim(),
    tamanhoEquipe: String(request.body.tamanhoEquipe || "").trim(),
    interesses: String(request.body.interesses || "").trim(),
    sobre: String(request.body.sobre || "").trim(),
  };
  if (!campos.nome || campos.nome.length > 100) return erroValidacao(response, "Informe um nome com até 100 caracteres.");
  if (!campos.area || campos.area.length > 100) return erroValidacao(response, "Informe uma área ou setor válido.");
  if (campos.localizacao.length > 120 || campos.disponibilidade.length > 80
      || campos.tamanhoEquipe.length > 80 || campos.interesses.length > 500 || campos.sobre.length > 2000) {
    return erroValidacao(response, "Revise os campos: alguns excedem o limite permitido.");
  }

  banco.prepare(`
    INSERT INTO perfis (usuario_id, nome, area, localizacao, disponibilidade, tamanho_equipe, interesses, sobre, atualizado_em)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(usuario_id) DO UPDATE SET
      nome = excluded.nome, area = excluded.area, localizacao = excluded.localizacao,
      disponibilidade = excluded.disponibilidade, tamanho_equipe = excluded.tamanho_equipe,
      interesses = excluded.interesses, sobre = excluded.sobre, atualizado_em = CURRENT_TIMESTAMP
  `).run(
    request.usuario.id,
    campos.nome,
    campos.area,
    campos.localizacao,
    campos.disponibilidade,
    campos.tamanhoEquipe,
    campos.interesses,
    campos.sobre,
  );
  response.json({ proximo: tipo === "empresa" ? "/empresa.html" : "/empregado.html" });
});

app.get("/api/perfis", exigirUsuario, (request, response) => {
  const tipoAlvo = request.usuario.tipo === "empresa" ? "empregado" : "empresa";
  const busca = String(request.query.q || "").trim().slice(0, 120);
  const localizacao = String(request.query.localizacao || "").trim().slice(0, 120);
  const area = String(request.query.area || "").trim().slice(0, 100);
  const ordem = request.query.ordem === "recentes" ? "p.atualizado_em DESC" : "p.nome COLLATE NOCASE";
  const perfis = banco.prepare(`
    SELECT u.id, u.tipo, p.nome, p.area, p.localizacao, p.disponibilidade,
      p.tamanho_equipe, p.interesses, p.sobre, p.atualizado_em
    FROM perfis p
    JOIN usuarios u ON u.id = p.usuario_id
    WHERE u.tipo = ? AND u.id != ?
      AND (? = '' OR p.nome LIKE ? OR p.area LIKE ? OR p.localizacao LIKE ? OR p.interesses LIKE ? OR p.sobre LIKE ?)
      AND (? = '' OR p.localizacao LIKE ?)
      AND (? = '' OR p.area LIKE ?)
    ORDER BY ${ordem}
    LIMIT 100
  `).all(
    tipoAlvo,
    request.usuario.id,
    busca,
    `%${busca}%`,
    `%${busca}%`,
    `%${busca}%`,
    `%${busca}%`,
    `%${busca}%`,
    localizacao,
    `%${localizacao}%`,
    area,
    `%${area}%`,
  );
  response.json(perfis);
});

app.get("/api/perfis/:id", exigirUsuario, (request, response) => {
  const perfil = banco.prepare(`
    SELECT u.id, u.tipo, p.nome, p.area, p.localizacao, p.disponibilidade,
      p.tamanho_equipe, p.interesses, p.sobre, p.atualizado_em
    FROM usuarios u
    JOIN perfis p ON p.usuario_id = u.id
    WHERE u.id = ? AND u.id != ?
  `).get(Number(request.params.id), request.usuario.id);
  if (!perfil) return response.status(404).json({ erro: "Perfil não encontrado." });
  response.json(perfil);
});

app.get("/api/conversas", exigirUsuario, (request, response) => {
  const conversas = banco.prepare(`
    SELECT c.id, p.usuario_id AS outra_pessoa_id, p.nome AS outra_pessoa_nome,
      p.area AS outra_pessoa_area, p.localizacao AS outra_pessoa_localizacao,
      (SELECT conteudo FROM mensagens WHERE conversa_id = c.id ORDER BY id DESC LIMIT 1) AS ultima_mensagem,
      (SELECT criada_em FROM mensagens WHERE conversa_id = c.id ORDER BY id DESC LIMIT 1) AS atualizada_em
    FROM conversas c
    JOIN perfis p ON p.usuario_id = CASE
      WHEN c.usuario_menor = ? THEN c.usuario_maior ELSE c.usuario_menor END
    WHERE c.usuario_menor = ? OR c.usuario_maior = ?
    ORDER BY atualizada_em DESC
  `).all(request.usuario.id, request.usuario.id, request.usuario.id);
  response.json(conversas);
});

function buscarConversa(usuarioA, usuarioB) {
  const menor = Math.min(usuarioA, usuarioB);
  const maior = Math.max(usuarioA, usuarioB);
  return banco.prepare(
    "SELECT id FROM conversas WHERE usuario_menor = ? AND usuario_maior = ?",
  ).get(menor, maior);
}

app.get("/api/conversas/:id/mensagens", exigirUsuario, (request, response) => {
  const outraPessoaId = Number(request.params.id);
  const outraPessoa = banco.prepare(`
    SELECT u.id, u.tipo, p.nome, p.area, p.localizacao
    FROM usuarios u JOIN perfis p ON p.usuario_id = u.id
    WHERE u.id = ? AND u.id != ?
  `).get(outraPessoaId, request.usuario.id);
  if (!outraPessoa) return response.status(404).json({ erro: "Perfil não encontrado." });
  const conversa = buscarConversa(request.usuario.id, outraPessoaId);
  const mensagens = conversa
    ? banco.prepare(`
        SELECT id, remetente_id, conteudo, criada_em
        FROM mensagens WHERE conversa_id = ? ORDER BY id LIMIT 500
      `).all(conversa.id)
    : [];
  response.json({ outraPessoa, mensagens });
});

app.post("/api/conversas/:id/mensagens", exigirUsuario, (request, response) => {
  const outraPessoaId = Number(request.params.id);
  if (!Number.isSafeInteger(outraPessoaId) || outraPessoaId === request.usuario.id) {
    return erroValidacao(response, "Destinatário inválido.");
  }
  if (!banco.prepare("SELECT usuario_id FROM perfis WHERE usuario_id = ?").get(outraPessoaId)) {
    return response.status(404).json({ erro: "Perfil não encontrado." });
  }
  const conteudo = String(request.body.conteudo || "").trim();
  if (!conteudo || conteudo.length > 2000) {
    return erroValidacao(response, "A mensagem deve ter entre 1 e 2000 caracteres.");
  }

  const menor = Math.min(request.usuario.id, outraPessoaId);
  const maior = Math.max(request.usuario.id, outraPessoaId);
  banco.prepare(
    "INSERT OR IGNORE INTO conversas (usuario_menor, usuario_maior) VALUES (?, ?)",
  ).run(menor, maior);
  const conversa = buscarConversa(request.usuario.id, outraPessoaId);
  banco.prepare(
    "INSERT INTO mensagens (conversa_id, remetente_id, conteudo) VALUES (?, ?, ?)",
  ).run(conversa.id, request.usuario.id, conteudo);
  response.status(201).json({ proximo: `/mensagem-enviada.html?with=${outraPessoaId}` });
});

app.post("/api/recuperar", limitarTentativas("recuperar", 60 * 60 * 1000, 10, 5), tratarAssincrono(async (request, response) => {
  if (!process.env.SMTP_URL) {
    return response.status(503).json({
      erro: "A recuperação por e-mail não está configurada. Defina SMTP_URL no ambiente do servidor.",
    });
  }
  const email = String(request.body.email || "").trim().toLowerCase();
  if (!validarEmail(email)) return erroValidacao(response, "Informe um e-mail válido.");
  const usuario = banco.prepare("SELECT id, email FROM usuarios WHERE email = ?").get(email);
  if (usuario) {
    const token = crypto.randomBytes(32).toString("base64url");
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const expiraEm = Date.now() + 60 * 60 * 1000;
    banco.prepare(`
      INSERT INTO redefinicoes (usuario_id, token_hash, expira_em) VALUES (?, ?, ?)
      ON CONFLICT(usuario_id) DO UPDATE SET token_hash = excluded.token_hash, expira_em = excluded.expira_em
    `).run(usuario.id, tokenHash, expiraEm);
    const base = (process.env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/$/, "");
    const transporte = nodemailer.createTransport(process.env.SMTP_URL);
    await transporte.sendMail({
      to: usuario.email,
      subject: "Redefinição de senha do Conecta+",
      text: `Use este link para redefinir sua senha: ${base}/redefinir.html?token=${token}\nO link expira em uma hora.`,
    });
  }
  response.json({ mensagem: "Se o e-mail estiver cadastrado, enviaremos um link para redefinir a senha." });
}));

app.post("/api/redefinir", limitarTentativas("redefinir", 60 * 60 * 1000, 10, 10), tratarAssincrono(async (request, response) => {
  const token = String(request.body.token || "");
  const senha = String(request.body.senha || "");
  if (!token || senha.length < 8 || senha.length > 128) {
    return erroValidacao(response, "Informe um link válido e uma senha de 8 a 128 caracteres.");
  }
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const redefinicao = banco.prepare(
    "SELECT usuario_id FROM redefinicoes WHERE token_hash = ? AND expira_em > ?",
  ).get(tokenHash, Date.now());
  if (!redefinicao) return response.status(400).json({ erro: "O link é inválido ou expirou." });
  const sal = crypto.randomBytes(16).toString("hex");
  const hash = (await derivarSenha(senha, sal, 64)).toString("hex");
  banco.prepare("UPDATE usuarios SET senha_hash = ?, senha_salt = ? WHERE id = ?")
    .run(hash, sal, redefinicao.usuario_id);
  banco.prepare("UPDATE usuarios SET versao_sessao = versao_sessao + 1 WHERE id = ?")
    .run(redefinicao.usuario_id);
  banco.prepare("DELETE FROM redefinicoes WHERE usuario_id = ?").run(redefinicao.usuario_id);
  response.json({ proximo: "/login.html" });
}));

app.use("/css", express.static(path.join(pastaPublica, "css"), { index: false }));
app.get("/js/app.js", (_request, response) => (
  response.sendFile(path.join(pastaPublica, "js", "app.js"))
));

app.get("/", (_request, response) => response.sendFile(path.join(pastaPublica, "index.html")));
app.get("/:pagina", (request, response, next) => {
  const pagina = request.params.pagina;
  if (!paginas.has(pagina)) return next();
  const usuario = request.usuario;
  if (!paginasPublicas.has(pagina) && !usuario) return response.redirect("/login.html");
  if (pagina === "mensagem-enviada.html") {
    const destinatarioId = Number(request.query.with);
    if (!Number.isSafeInteger(destinatarioId)) return response.redirect("/chat.html");
    const conversa = buscarConversa(usuario.id, destinatarioId);
    const ultimaMensagem = conversa && banco.prepare(
      "SELECT remetente_id FROM mensagens WHERE conversa_id = ? ORDER BY id DESC LIMIT 1",
    ).get(conversa.id);
    if (!ultimaMensagem || ultimaMensagem.remetente_id !== usuario.id) {
      return response.redirect("/chat.html");
    }
  }

  if (usuario && ["empregado.html", "empresa.html", "perfil-empregado.html", "perfil-empresa.html"].includes(pagina)) {
    if (!usuario.tipo) return response.redirect("/escolha.html");
    const perfil = buscarPerfil(usuario.id);
    if (!perfil.nome) {
      const editor = usuario.tipo === "empresa" ? "perfil-empresa.html" : "perfil-empregado.html";
      if (pagina !== editor) return response.redirect(`/${editor}`);
    } else {
      const painel = usuario.tipo === "empresa" ? "empresa.html" : "empregado.html";
      if (pagina !== painel && ["empregado.html", "empresa.html"].includes(pagina)) {
        return response.redirect(`/${painel}`);
      }
      const editorCorreto = usuario.tipo === "empresa" ? "perfil-empresa.html" : "perfil-empregado.html";
      if (["perfil-empresa.html", "perfil-empregado.html"].includes(pagina) && pagina !== editorCorreto) {
        return response.redirect(`/${editorCorreto}`);
      }
    }
  }
  if (usuario && pagina === "escolha.html" && usuario.tipo) {
    const perfil = buscarPerfil(usuario.id);
    const destino = perfil.nome
      ? usuario.tipo === "empresa" ? "empresa.html" : "empregado.html"
      : usuario.tipo === "empresa" ? "perfil-empresa.html" : "perfil-empregado.html";
    return response.redirect(`/${destino}`);
  }
  response.sendFile(path.join(pastaPublica, pagina));
});

app.use((_request, response) => response.status(404).send("Página não encontrada."));
app.use((erro, _request, response, _next) => {
  console.error(erro);
  if (response.headersSent) return;
  if (erro.type === "entity.parse.failed") {
    return response.status(400).json({ erro: "Os dados enviados não são válidos." });
  }
  response.status(500).json({ erro: "Não foi possível concluir a operação. Tente novamente." });
});

app.listen(port, "0.0.0.0", () => {
  console.log(`Servidor disponível na porta ${port}`);
});
