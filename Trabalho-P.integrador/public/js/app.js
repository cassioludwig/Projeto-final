function escapar(valor) {
  return String(valor || "").replace(/[&<>"']/g, (caractere) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[caractere]);
}

function mostrarMensagem(texto, tipo) {
  let aviso = document.querySelector("#mensagem-status");
  if (!aviso) {
    aviso = document.createElement("div");
    aviso.id = "mensagem-status";
    aviso.setAttribute("role", "status");
    const principal = document.querySelector("main");
    if (principal) principal.prepend(aviso);
  }
  aviso.className = `alert alert-${tipo === "erro" ? "danger" : "success"}`;
  aviso.textContent = texto;
}

async function requisitar(url, opcoes = {}) {
  const metodo = (opcoes.method || "GET").toUpperCase();
  const cabecalhos = {
    "Content-Type": "application/x-www-form-urlencoded",
    ...(opcoes.headers || {}),
  };
  if (!["GET", "HEAD", "OPTIONS"].includes(metodo)) {
    const respostaCsrf = await fetch("/api/csrf", { credentials: "same-origin" });
    const tokenCsrf = await respostaCsrf.json();
    if (!respostaCsrf.ok) throw new Error(tokenCsrf.erro || "Não foi possível validar a solicitação.");
    cabecalhos["X-CSRF-Token"] = tokenCsrf.token;
  }

  const resposta = await fetch(url, {
    credentials: "same-origin",
    ...opcoes,
    headers: cabecalhos,
  });
  const dados = await resposta.json();
  if (!resposta.ok) throw new Error(dados.erro || "Não foi possível concluir a operação.");
  return dados;
}

function prepararFormularios() {
  document.querySelectorAll("form[data-api]").forEach((formulario) => {
    formulario.addEventListener("submit", async (evento) => {
      evento.preventDefault();
      if (formulario.dataset.confirmar && !window.confirm(formulario.dataset.confirmar)) return;
      const botao = formulario.querySelector('[type="submit"]');
      if (botao) botao.disabled = true;
      try {
        const dados = await requisitar(formulario.action, {
          method: "POST",
          body: new URLSearchParams(new FormData(formulario)),
        });
        if (dados.proximo) {
          window.location.assign(dados.proximo);
        } else {
          mostrarMensagem(dados.mensagem || "Operação concluída.", "sucesso");
          formulario.reset();
        }
      } catch (erro) {
        mostrarMensagem(erro.message, "erro");
      } finally {
        if (botao) botao.disabled = false;
      }
    });
  });
}

function prepararAcoes() {
  document.querySelectorAll("[data-tipo-perfil]").forEach((link) => {
    link.addEventListener("click", async (evento) => {
      evento.preventDefault();
      try {
        const dados = await requisitar("/api/tipo", {
          method: "POST",
          body: new URLSearchParams({ tipo: link.dataset.tipoPerfil }),
        });
        window.location.assign(dados.proximo);
      } catch (erro) {
        mostrarMensagem(erro.message, "erro");
      }
    });
  });

  document.addEventListener("click", async (evento) => {
    const botao = evento.target.closest("[data-sair]");
    if (!botao) return;
    evento.preventDefault();
    try {
      const dados = await requisitar("/api/sair", { method: "POST" });
      window.location.assign(dados.proximo);
    } catch (erro) {
      mostrarMensagem(erro.message, "erro");
    }
  });
}

async function carregarUsuario() {
  const usuario = await requisitar("/api/eu");
  const pagina = location.pathname.split("/").pop() || "index.html";
  if (!usuario) {
    if (!["index.html", "cadastro.html", "login.html", "recuperar.html", "redefinir.html"].includes(pagina)) {
      location.replace("/login.html");
    }
    return null;
  }

  const navegacao = document.querySelector(".navbar .container");
  if (navegacao && !navegacao.querySelector("[data-sair]")) {
    const acoes = document.createElement("div");
    acoes.className = "ms-auto d-flex align-items-center gap-3";
    acoes.innerHTML = `<a class="nav-link" href="/conta.html">Conta</a>
      <span class="text-muted small">${escapar(usuario.nome || usuario.email)}</span>
      <button class="btn btn-outline-primary" type="button" data-sair>Sair</button>`;
    navegacao.append(acoes);
  }

  const editor = usuario.tipo === "empresa" ? "perfil-empresa.html" : "perfil-empregado.html";
  if (!usuario.nome && usuario.tipo && !["escolha.html", editor].includes(pagina)) {
    location.replace(`/${editor}`);
    return usuario;
  }
  if (!usuario.tipo && !["escolha.html", "index.html", "cadastro.html", "login.html"].includes(pagina)) {
    location.replace("/escolha.html");
    return usuario;
  }
  return usuario;
}

function desenharCartao(perfil, empresa) {
  const localizacao = perfil.localizacao ? ` · ${escapar(perfil.localizacao)}` : "";
  const detalhes = perfil.tipo === "empresa"
    ? [perfil.tamanho_equipe].filter(Boolean).map(escapar).join(" · ")
    : [perfil.disponibilidade].filter(Boolean).map(escapar).join(" · ");
  const sobre = perfil.sobre ? `<p class="small text-muted">${escapar(perfil.sobre)}</p>` : "";
  const interesses = perfil.interesses ? `<p class="small"><strong>Interesses:</strong> ${escapar(perfil.interesses)}</p>` : "";
  return `<div class="col-md-6 col-xl-4"><article class="profile-row">
    <div class="d-flex gap-3 align-items-center mb-3">
      <span class="avatar"><i class="bi ${empresa ? "bi-building" : "bi-person"}"></i></span>
      <div><h2 class="h5 mb-1">${escapar(perfil.nome)}</h2>
        <p class="text-muted small mb-0">${escapar(perfil.area)}${localizacao}</p>
        ${detalhes ? `<p class="text-muted small mb-0">${detalhes}</p>` : ""}
      </div>
    </div>${sobre}${interesses}
    <div class="d-flex gap-2">
      <a class="btn btn-outline-primary" href="/perfil.html?user=${perfil.id}">Ver perfil</a>
      <a class="btn btn-primary flex-grow-1" href="/chat.html?with=${perfil.id}">Enviar mensagem</a>
    </div>
  </article></div>`;
}

async function carregarPerfis() {
  const lista = document.querySelector("#lista-perfis");
  if (!lista) return;
  const parametros = new URLSearchParams(location.search);
  const usuario = await requisitar("/api/eu");
  const perfis = await requisitar(`/api/perfis?${parametros.toString()}`);
  const empresa = usuario.tipo === "empregado";
  lista.innerHTML = perfis.length
    ? perfis.map((perfil) => desenharCartao(perfil, empresa)).join("")
    : `<div class="col-12"><div class="empty-state">
        <h2 class="h5">Nenhum perfil encontrado</h2>
        <p class="text-muted mb-0">Ainda não há perfis cadastrados que correspondam a esta busca.</p>
      </div></div>`;
  const total = document.querySelector("#total-resultados");
  if (total) total.textContent = `${perfis.length} perfil${perfis.length === 1 ? "" : "is"} encontrado${perfis.length === 1 ? "" : "s"}.`;
}

async function prepararPerfil() {
  const formulario = document.querySelector("#form-perfil");
  if (formulario) {
    const usuario = await requisitar("/api/eu");
    const papel = usuario.tipo === "empresa" ? "empresa" : "empregado";
    if (!usuario.tipo) return location.replace("/escolha.html");
    Object.entries({
      nome: usuario.nome,
      area: usuario.area,
      localizacao: usuario.localizacao,
      disponibilidade: usuario.disponibilidade,
      tamanhoEquipe: usuario.tamanho_equipe,
      interesses: usuario.interesses,
      sobre: usuario.sobre,
    }).forEach(([nome, valor]) => {
      const campo = formulario.elements.namedItem(nome);
      if (campo && valor) campo.value = valor;
    });
    const campoEquipe = formulario.elements.namedItem("tamanhoEquipe");
    const campoDisponibilidade = formulario.elements.namedItem("disponibilidade");
    if (campoEquipe) campoEquipe.closest(".col-md-6, .col-md-4")?.classList.toggle("d-none", papel !== "empresa");
    if (campoDisponibilidade) campoDisponibilidade.closest(".col-md-6")?.classList.toggle("d-none", papel !== "empregado");
    return;
  }

  const perfil = document.querySelector("#perfil-detalhe");
  if (!perfil) return;
  const id = new URLSearchParams(location.search).get("user");
  const dados = id ? await requisitar(`/api/perfis/${encodeURIComponent(id)}`) : await requisitar("/api/eu");
  const campos = {
    "#perfil-nome": dados.nome,
    "#perfil-area": [dados.area, dados.localizacao].filter(Boolean).join(" · "),
    "#perfil-sobre": dados.sobre || "Nenhuma descrição informada.",
    "#perfil-interesses": dados.interesses || "Nenhum interesse informado.",
  };
  Object.entries(campos).forEach(([seletor, valor]) => {
    const elemento = document.querySelector(seletor);
    if (elemento) elemento.textContent = valor;
  });
  const editar = document.querySelector("#editar-perfil");
  if (editar) {
    if (id) editar.remove();
    else editar.href = dados.tipo === "empresa" ? "/perfil-empresa.html" : "/perfil-empregado.html";
  }
  const acao = document.querySelector("#perfil-mensagem");
  if (acao) {
    if (!id) acao.remove();
    else acao.href = `/chat.html?with=${encodeURIComponent(id)}`;
  }
}

async function carregarConversas() {
  const area = document.querySelector("#conteudo-chat");
  if (!area) return;
  const id = new URLSearchParams(location.search).get("with");
  if (!id) {
    const conversas = await requisitar("/api/conversas");
    area.innerHTML = conversas.length
      ? `<h1 class="h3 mb-4">Conversas</h1><div class="list-group">${conversas.map((conversa) => `
        <a class="list-group-item list-group-item-action" href="/chat.html?with=${conversa.outra_pessoa_id}">
          <strong>${escapar(conversa.outra_pessoa_nome)}</strong>
          <span class="d-block text-muted small">${escapar(conversa.ultima_mensagem || "")}</span>
        </a>`).join("")}</div>`
      : `<div class="empty-state"><h1 class="h4">Suas conversas</h1>
          <p class="text-muted mb-0">Você ainda não iniciou nenhuma conversa. Encontre um perfil para enviar uma mensagem.</p>
          <a class="btn btn-primary mt-3" href="${(await requisitar("/api/eu")).tipo === "empresa" ? "/empresa.html" : "/empregado.html"}">Encontrar perfis</a>
        </div>`;
    return;
  }

  const dados = await requisitar(`/api/conversas/${encodeURIComponent(id)}/mensagens`);
  const usuario = await requisitar("/api/eu");
  area.innerHTML = `<div class="conversation-shell overflow-hidden">
    <div class="p-3 border-bottom d-flex align-items-center gap-3">
      <span class="avatar"><i class="bi ${dados.outraPessoa.tipo === "empresa" ? "bi-building" : "bi-person"}"></i></span>
      <div><h1 class="h5 mb-1">${escapar(dados.outraPessoa.nome)}</h1>
        <span class="text-muted small">${escapar([dados.outraPessoa.area, dados.outraPessoa.localizacao].filter(Boolean).join(" · "))}</span>
      </div>
    </div>
    <div class="chat-window p-4" id="lista-mensagens">${dados.mensagens.length
      ? dados.mensagens.map((mensagem) => `<div class="bubble mb-3 ${mensagem.remetente_id === usuario.id ? "mine" : ""}">${escapar(mensagem.conteudo)}</div>`).join("")
      : `<p class="text-center text-muted">Esta conversa ainda não tem mensagens. Escreva para iniciar.</p>`}
    </div>
    <form class="border-top p-3 d-flex gap-2" action="/api/conversas/${encodeURIComponent(id)}/mensagens" method="post" data-api>
      <label class="visually-hidden" for="conteudo">Mensagem</label>
      <input class="form-control" id="conteudo" name="conteudo" maxlength="2000" placeholder="Escreva uma mensagem..." required>
      <button class="btn btn-primary" type="submit" aria-label="Enviar mensagem">Enviar</button>
    </form>
  </div>`;
  prepararFormularios();
  const mensagens = document.querySelector("#lista-mensagens");
  mensagens.scrollTop = mensagens.scrollHeight;
}

async function iniciarAplicacao() {
  prepararFormularios();
  prepararAcoes();
  const pagina = location.pathname.split("/").pop() || "index.html";
  const usuario = await carregarUsuario();
  if (pagina === "perfil-empregado.html" || pagina === "perfil-empresa.html") {
    await prepararPerfil();
  }
  if (pagina === "perfil.html") await prepararPerfil();
  if (["empregado.html", "empresa.html", "recomendacoes.html"].includes(pagina)) await carregarPerfis();
  if (pagina === "chat.html") await carregarConversas();

  if (pagina === "redefinir.html") {
    const token = new URLSearchParams(location.search).get("token");
    const campo = document.querySelector('[name="token"]');
    if (campo && token) campo.value = token;
  }

  if (pagina === "mensagem-enviada.html") {
    const id = new URLSearchParams(location.search).get("with");
    const link = document.querySelector("#link-conversa");
    if (id && link) link.href = `/chat.html?with=${encodeURIComponent(id)}`;
    if (id) {
      const dados = await requisitar(`/api/conversas/${encodeURIComponent(id)}/mensagens`);
      const titulo = document.querySelector("#mensagem-destinatario");
      if (titulo) titulo.textContent = dados.outraPessoa.nome;
    }
  }

  const saudacao = document.querySelector("#saudacao");
  if (saudacao && usuario) saudacao.textContent = usuario.nome || usuario.email;
}

iniciarAplicacao().catch((erro) => {
  mostrarMensagem(erro.message, "erro");
});
