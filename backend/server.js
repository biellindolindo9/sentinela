const express = require("express");
const fs = require("fs");
const path = require("path");
const cors = require("cors");

const app = express();
const PORT = process.env.PORT || 3000;

const FRONTEND_DIR = path.join(__dirname, "../frontend");
const DB_FILE = path.join(__dirname, "db.json");

app.use(cors());
app.use(express.json({ limit: "2mb" }));
app.use(express.static(FRONTEND_DIR));

const estruturaInicial = {
  usuarios: [],
  pacientes: [],
  triagens: [],
  consultas: [],
  internacoes: [],
  medicacoes: [],
  estoque: [],
  movimentacoes: [],
  tv_chamada: null,
  tv_historico: [],
  avisos: []
};

function readDB() {
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify(estruturaInicial, null, 2));
  }

  const db = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));

  for (const chave of Object.keys(estruturaInicial)) {
    if (db[chave] === undefined) {
      db[chave] = Array.isArray(estruturaInicial[chave])
        ? []
        : estruturaInicial[chave];
    }
  }

  if (!db.usuarios.some(u => u.tipo === "admin")) {
    db.usuarios.push({
      usuario: "admin",
      senha: "123",
      tipo: "admin"
    });
    writeDB(db);
  }

  return db;
}

function writeDB(db) {
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function respostaErro(res, mensagem, status = 400) {
  return res.status(status).json({ erro: mensagem });
}

function normalizarCPF(cpf) {
  return String(cpf || "").replace(/\D/g, "");
}

function encontrarPaciente(db, identificador) {
  return db.pacientes.find(p =>
    String(p.id) === String(identificador) ||
    p.nome?.toLowerCase() === String(identificador).toLowerCase()
  );
}

// ======================================================
// LOGIN
// ======================================================

app.post("/login", (req, res) => {
  const db = readDB();

  const usuario = String(req.body.usuario || "").trim();
  const senha = String(req.body.senha || "");

  const encontrado = db.usuarios.find(u =>
    u.usuario === usuario && u.senha === senha
  );

  if (!encontrado) {
    return respostaErro(res, "Usuário ou senha incorretos.", 401);
  }

  res.json({
    usuario: encontrado.usuario,
    tipo: encontrado.tipo
  });
});

// ======================================================
// CADASTRO DE PACIENTES
// ======================================================

app.post("/atendimento", (req, res) => {
  const db = readDB();

  const nome = String(req.body.nome || "").trim();
  const cpf = normalizarCPF(req.body.cpf);
  const tipo = String(req.body.tipo || "Particular");

  if (!nome) {
    return respostaErro(res, "Informe o nome do paciente.");
  }

  if (!/^\d{11}$/.test(cpf)) {
    return respostaErro(res, "O CPF deve conter exatamente 11 números.");
  }

  const duplicado = db.pacientes.find(p =>
    normalizarCPF(p.cpf) === cpf &&
    p.status !== "alta" &&
    p.status !== "cancelado"
  );

  if (duplicado) {
    return respostaErro(
      res,
      "Já existe um cadastro ativo com este CPF."
    );
  }

  const paciente = {
    id: Date.now(),
    nome,
    cpf,
    tipo,
    status: "triagem",
    createdAt: new Date().toISOString(),
    historico: []
  };

  db.pacientes.push(paciente);
  writeDB(db);

  res.status(201).json(paciente);
});

app.get("/pacientes", (req, res) => {
  const db = readDB();
  res.json(db.pacientes);
});

// Busca pacientes pelo nome ou CPF
app.get("/pacientes/buscar", (req, res) => {
  const db = readDB();
  const termo = String(req.query.q || "").toLowerCase();
  const cpf = normalizarCPF(termo);

  const encontrados = db.pacientes.filter(p =>
    String(p.nome || "").toLowerCase().includes(termo) ||
    normalizarCPF(p.cpf).includes(cpf)
  );

  res.json(encontrados);
});

// ======================================================
// SITUAÇÕES DO PACIENTE
// ======================================================

app.patch("/pacientes/:id/status", (req, res) => {
  const db = readDB();
  const paciente = encontrarPaciente(db, req.params.id);

  if (!paciente) {
    return respostaErro(res, "Paciente não encontrado.", 404);
  }

  const statusPermitidos = [
    "cancelado",
    "ausente",
    "abandono",
    "saiu_apos_triagem",
    "transferido",
    "alta"
  ];

  const status = String(req.body.status || "");

  if (!statusPermitidos.includes(status)) {
    return respostaErro(res, "Situação inválida.");
  }

  paciente.status = status;
  paciente.motivoEncerramento = String(req.body.motivo || "");
  paciente.dataEncerramento = new Date().toISOString();

  writeDB(db);
  res.json(paciente);
});

app.patch("/pacientes/:id/ausente", (req, res) => {
  const db = readDB();
  const paciente = encontrarPaciente(db, req.params.id);

  if (!paciente) {
    return respostaErro(res, "Paciente não encontrado.", 404);
  }

  if (paciente.status !== "triagem") {
    return respostaErro(
      res,
      "Este paciente não está mais aguardando triagem."
    );
  }

  paciente.status = "ausente";
  paciente.motivoAusencia = req.body.motivo ||
    "Paciente deixou a unidade antes da triagem";
  paciente.dataAusencia = new Date().toISOString();

  writeDB(db);
  res.json({ sucesso: true, paciente });
});

// ======================================================
// CLASSIFICAÇÃO DE RISCO — APOIO, NÃO DIAGNÓSTICO
// ======================================================

function identificarEmergencia(sintoma, observacao) {
  const texto = `${sintoma} ${observacao}`
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

  const sinais = [
    "suspeita de avc",
    "infarto",
    "hemorragia",
    "convulsao",
    "inconsciente",
    "perda de consciencia",
    "falta de ar grave",
    "dor no peito intensa"
  ];

  return sinais.some(s => texto.includes(s));
}

function classificarPorRegras(sintoma, temperatura, observacao) {
  if (identificarEmergencia(sintoma, observacao)) {
    return {
      risco: "vermelho",
      justificativa: "Possível sinal de emergência. Requer avaliação imediata da equipe."
    };
  }

  if (temperatura >= 39) {
    return {
      risco: "vermelho",
      justificativa: "Temperatura elevada. Requer avaliação rápida."
    };
  }

  if (
    temperatura >= 38 ||
    ["febre", "vomito", "diarreia"].includes(sintoma.toLowerCase())
  ) {
    return {
      risco: "amarelo",
      justificativa: "Os dados indicam necessidade de avaliação prioritária."
    };
  }

  return {
    risco: "verde",
    justificativa: "As regras automáticas não identificaram os sinais previstos de alerta."
  };
}

app.post("/classificar-risco", (req, res) => {
  const sintoma = String(req.body.sintoma || "").trim();
  const observacao = String(req.body.observacao || "").trim();
  const temperatura = Number(req.body.temperatura);

  if (
    !sintoma ||
    !Number.isFinite(temperatura) ||
    temperatura < 30 ||
    temperatura > 45
  ) {
    return respostaErro(res, "Informe o sintoma e uma temperatura válida.");
  }

  const resultado = classificarPorRegras(
    sintoma,
    temperatura,
    observacao
  );

  res.json({
    ...resultado,
    metodo: "Regras automáticas de apoio",
    aviso: "A classificação deve ser conferida por um profissional de saúde."
  });
});

// ======================================================
// TRIAGEM
// ======================================================

app.post("/triagem", (req, res) => {
  const db = readDB();

  const nome = String(req.body.nome || "").trim();
  const sintoma = String(req.body.sintoma || "").trim();
  const temperatura = Number(req.body.temperatura);
  const risco = String(req.body.risco || "").toLowerCase();

  if (!nome || !sintoma || !Number.isFinite(temperatura)) {
    return respostaErro(res, "Preencha os dados obrigatórios da triagem.");
  }

  if (!["vermelho", "amarelo", "verde"].includes(risco)) {
    return respostaErro(res, "Classificação de risco inválida.");
  }

  const triagem = {
    id: Date.now(),
    pacienteId: req.body.pacienteId || null,
    nome,
    sintoma,
    temperatura,
    alergia: req.body.alergia || "",
    observacao: req.body.observacao || "",
    risco,
    justificativaRisco: req.body.justificativaRisco || "",
    metodoClassificacao: req.body.metodoClassificacao || "",
    status: "aguardando_medico",
    createdAt: new Date().toISOString()
  };

  db.triagens.push(triagem);

  const paciente = encontrarPaciente(
    db,
    req.body.pacienteId || nome
  );

  if (paciente) {
    paciente.status = "aguardando_medico";
    paciente.ultimaTriagem = triagem.id;
  }

  writeDB(db);
  res.status(201).json(triagem);
});

app.get("/triagens", (req, res) => {
  const db = readDB();

  res.json(db.triagens.filter(t =>
    t.status === "aguardando_medico" ||
    t.status === "em_atendimento"
  ));
});

// ======================================================
// CONSULTA MÉDICA
// ======================================================

app.post("/consulta", (req, res) => {
  const db = readDB();

  const nome = String(req.body.paciente || "").trim();
  const paciente = encontrarPaciente(
    db,
    req.body.pacienteId || nome
  );

  if (!nome) {
    return respostaErro(res, "Paciente não informado.");
  }

  const tipoDestino = req.body.tipoDestino || "alta";
  const medicacao = String(req.body.medicacao || "").trim();

  const consulta = {
    id: Date.now(),
    pacienteId: paciente?.id || req.body.pacienteId || null,
    paciente: nome,
    diagnostico: req.body.diagnostico || "",
    medicacao,
    obs: req.body.obs || "",
    tipoDestino,
    status: medicacao ? "aguardando_medicacao" : "concluida",
    createdAt: new Date().toISOString()
  };

  db.consultas.push(consulta);

  if (paciente) {
    paciente.historico = paciente.historico || [];
    paciente.historico.push({
      tipo: "consulta",
      consultaId: consulta.id,
      data: consulta.createdAt
    });

    if (tipoDestino === "internacao") {
      paciente.status = "internado";
    } else if (medicacao) {
      paciente.status = "sala_medicacao";
    } else {
      paciente.status = "alta";
    }
  }

  const triagem = db.triagens.find(t =>
    String(t.pacienteId) === String(paciente?.id) ||
    (t.nome === nome && t.status !== "alta")
  );

  if (triagem) {
    triagem.status = tipoDestino === "internacao"
      ? "internado"
      : medicacao
        ? "sala_medicacao"
        : "alta";
  }

  writeDB(db);
  res.status(201).json(consulta);
});

// ======================================================
// SALA DE MEDICAÇÃO
// ======================================================

app.get("/medicacoes", (req, res) => {
  const db = readDB();

  res.json(db.consultas.filter(c =>
    c.medicacao &&
    c.status === "aguardando_medicacao"
  ));
});

app.get("/lista-medicacoes", (req, res) => {
  res.json([
    "Dipirona",
    "Paracetamol",
    "Ibuprofeno",
    "Amoxicilina",
    "Azitromicina",
    "Loratadina",
    "Omeprazol",
    "Buscopan",
    "Dramin",
    "Soro fisiológico"
  ]);
});

app.post("/medicacoes/:id/registrar", (req, res) => {
  const db = readDB();

  const consulta = db.consultas.find(
    c => String(c.id) === String(req.params.id)
  );

  if (!consulta) {
    return respostaErro(res, "Prescrição não encontrada.", 404);
  }

  if (consulta.status !== "aguardando_medicacao") {
    return respostaErro(res, "Esta prescrição não está pendente.");
  }

  const responsavel = String(req.body.responsavel || "").trim();

  if (!responsavel) {
    return respostaErro(res, "Informe o responsável pelo registro.");
  }

  consulta.status = "medicacao_registrada";
  consulta.registroMedicacao = {
    responsavel,
    horario: new Date().toISOString(),
    observacao: req.body.observacao || ""
  };

  const paciente = encontrarPaciente(
    db,
    consulta.pacienteId || consulta.paciente
  );

  if (paciente) {
    paciente.status = "alta";
  }

  writeDB(db);
  res.json({ sucesso: true, consulta });
});

app.post("/medicacoes/:id/devolver", (req, res) => {
  const db = readDB();

  const consulta = db.consultas.find(
    c => String(c.id) === String(req.params.id)
  );

  if (!consulta) {
    return respostaErro(res, "Prescrição não encontrada.", 404);
  }

  consulta.status = "devolvida_ao_medico";
  consulta.motivoDevolucao = String(req.body.motivo || "");
  consulta.dataDevolucao = new Date().toISOString();

  const paciente = encontrarPaciente(
    db,
    consulta.pacienteId || consulta.paciente
  );

  if (paciente) {
    paciente.status = "aguardando_medico";
  }

  writeDB(db);
  res.json({ sucesso: true, consulta });
});

// ======================================================
// ALTA
// ======================================================

app.post("/alta", (req, res) => {
  const db = readDB();
  const paciente = encontrarPaciente(
    db,
    req.body.pacienteId || req.body.paciente
  );

  if (!paciente) {
    return respostaErro(res, "Paciente não encontrado.", 404);
  }

  const consultaPendente = db.consultas.some(c =>
    String(c.pacienteId) === String(paciente.id) &&
    c.status === "aguardando_medicacao"
  );

  if (consultaPendente) {
    return respostaErro(
      res,
      "O paciente ainda possui uma prescrição pendente na sala de medicação."
    );
  }

  paciente.status = "alta";
  paciente.dataAlta = new Date().toISOString();

  writeDB(db);
  res.json({ sucesso: true, paciente });
});

// ======================================================
// INTERNAÇÃO — DOIS LEITOS DE DEMONSTRAÇÃO
// ======================================================

app.get("/internacoes", (req, res) => {
  const db = readDB();

  res.json(db.internacoes.filter(i => i.status === "internado"));
});

app.post("/internacoes", (req, res) => {
  const db = readDB();

  const ativos = db.internacoes.filter(i => i.status === "internado");

  if (ativos.length >= 2) {
    return respostaErro(
      res,
      "Os dois leitos disponíveis estão ocupados."
    );
  }

  const paciente = encontrarPaciente(
    db,
    req.body.pacienteId || req.body.paciente
  );

  if (!paciente) {
    return respostaErro(res, "Paciente não encontrado.", 404);
  }

  const leito = String(req.body.leito || `0${ativos.length + 1}`);

  const leitoOcupado = ativos.some(i => i.leito === leito);

  if (leitoOcupado) {
    return respostaErro(res, "Este leito já está ocupado.");
  }

  const internacao = {
    id: Date.now(),
    pacienteId: paciente.id,
    paciente: paciente.nome,
    cpf: paciente.cpf || "",
    quarto: req.body.quarto || "01",
    leito,
    motivo: req.body.motivo || "",
    diagnostico: req.body.diagnostico || "",
    observacao: req.body.observacao || "",
    medicacao: req.body.medicacao || "",
    status: "internado",
    dataInternacao: new Date().toISOString(),
    dataAlta: null
  };

  db.internacoes.push(internacao);
  paciente.status = "internado";

  writeDB(db);
  res.status(201).json(internacao);
});

app.get("/internacoes/:id", (req, res) => {
  const db = readDB();

  const internacao = db.internacoes.find(
    i => String(i.id) === String(req.params.id)
  );

  if (!internacao) {
    return respostaErro(res, "Internação não encontrada.", 404);
  }

  res.json(internacao);
});

app.post("/internacoes/:id/alta", (req, res) => {
  const db = readDB();

  const internacao = db.internacoes.find(
    i => String(i.id) === String(req.params.id)
  );

  if (!internacao) {
    return respostaErro(res, "Internação não encontrada.", 404);
  }

  internacao.status = "alta";
  internacao.dataAlta = new Date().toISOString();

  const paciente = encontrarPaciente(
    db,
    internacao.pacienteId || internacao.paciente
  );

  if (paciente) {
    paciente.status = "alta";
    paciente.dataAlta = internacao.dataAlta;
  }

  writeDB(db);
  res.json({ sucesso: true, internacao });
});

// ======================================================
// ALMOXARIFADO
// ======================================================

app.get("/estoque", (req, res) => {
  const db = readDB();
  res.json(db.estoque);
});

app.post("/estoque", (req, res) => {
  const db = readDB();

  const nome = String(req.body.nome || "").trim();
  const quantidade = Number(req.body.quantidade);
  const minimo = Number(req.body.minimo || 0);

  if (!nome || !Number.isFinite(quantidade) || quantidade < 0) {
    return respostaErro(res, "Informe nome e quantidade válida.");
  }

  const item = {
    id: Date.now(),
    nome,
    categoria: req.body.categoria || "Material",
    quantidade,
    minimo,
    validade: req.body.validade || "",
    unidade: req.body.unidade || "unidade",
    createdAt: new Date().toISOString()
  };

  db.estoque.push(item);
  writeDB(db);

  res.status(201).json(item);
});

app.patch("/estoque/:id", (req, res) => {
  const db = readDB();

  const item = db.estoque.find(
    i => String(i.id) === String(req.params.id)
  );

  if (!item) {
    return respostaErro(res, "Produto não encontrado.", 404);
  }

  if (req.body.nome !== undefined) item.nome = req.body.nome;
  if (req.body.minimo !== undefined) item.minimo = Number(req.body.minimo);
  if (req.body.validade !== undefined) item.validade = req.body.validade;
  if (req.body.categoria !== undefined) item.categoria = req.body.categoria;

  writeDB(db);
  res.json(item);
});

app.post("/estoque/:id/movimentar", (req, res) => {
  const db = readDB();

  const item = db.estoque.find(
    i => String(i.id) === String(req.params.id)
  );

  if (!item) {
    return respostaErro(res, "Produto não encontrado.", 404);
  }

  const tipo = req.body.tipo;
  const quantidade = Number(req.body.quantidade);

  if (!["entrada", "saida"].includes(tipo)) {
    return respostaErro(res, "Tipo de movimentação inválido.");
  }

  if (!Number.isFinite(quantidade) || quantidade <= 0) {
    return respostaErro(res, "Informe uma quantidade válida.");
  }

  if (tipo === "saida" && quantidade > item.quantidade) {
    return respostaErro(res, "Estoque insuficiente.");
  }

  item.quantidade += tipo === "entrada" ? quantidade : -quantidade;

  db.movimentacoes.unshift({
    id: Date.now(),
    itemId: item.id,
    produto: item.nome,
    tipo,
    quantidade,
    responsavel: req.body.responsavel || "Não informado",
    data: new Date().toISOString()
  });

  writeDB(db);
  res.json({ sucesso: true, item });
});

app.get("/estoque/movimentacoes", (req, res) => {
  const db = readDB();
  res.json(db.movimentacoes);
});

// ======================================================
// ADMINISTRAÇÃO
// ======================================================

app.get("/admin/resumo", (req, res) => {
  const db = readDB();

  res.json({
    pacientes: db.pacientes.length,
    aguardandoTriagem: db.pacientes.filter(p => p.status === "triagem").length,
    aguardandoMedico: db.pacientes.filter(p => p.status === "aguardando_medico").length,
    internados: db.internacoes.filter(i => i.status === "internado").length,
    medicacoesPendentes: db.consultas.filter(c => c.status === "aguardando_medicacao").length,
    usuarios: db.usuarios.length,
    produtosEstoque: db.estoque.length,
    estoqueBaixo: db.estoque.filter(i => i.quantidade <= i.minimo).length
  });
});

app.get("/admin/usuarios", (req, res) => {
  const db = readDB();

  res.json(db.usuarios.map(u => ({
    usuario: u.usuario,
    tipo: u.tipo
  })));
});

app.post("/admin/usuarios", (req, res) => {
  const db = readDB();

  const usuario = String(req.body.usuario || "").trim();
  const senha = String(req.body.senha || "");
  const tipo = String(req.body.tipo || "");

  const tipos = [
    "admin",
    "triagem",
    "medico",
    "atendimento",
    "medicacao",
    "almoxarifado"
  ];

  if (!usuario || !senha || !tipos.includes(tipo)) {
    return respostaErro(res, "Preencha usuário, senha e função válida.");
  }

  if (db.usuarios.some(u => u.usuario === usuario)) {
    return respostaErro(res, "Este usuário já existe.");
  }

  db.usuarios.push({ usuario, senha, tipo });
  writeDB(db);

  res.status(201).json({ sucesso: true });
});

app.delete("/admin/usuarios/:usuario", (req, res) => {
  const db = readDB();

  if (req.params.usuario === "admin") {
    return respostaErro(res, "O usuário principal não pode ser removido.");
  }

  const antes = db.usuarios.length;

  db.usuarios = db.usuarios.filter(
    u => u.usuario !== req.params.usuario
  );

  if (antes === db.usuarios.length) {
    return respostaErro(res, "Usuário não encontrado.", 404);
  }

  writeDB(db);
  res.json({ sucesso: true });
});

// ======================================================
// TV E AVISOS
// ======================================================

app.post("/tv/chamar", (req, res) => {
  const db = readDB();

  const chamada = {
    id: Date.now().toString(),
    localTipo: req.body.localTipo || "GUICHÊ",
    localNumero: req.body.localNumero || "01",
    paciente: req.body.paciente || "",
    hora: new Date().toLocaleTimeString("pt-BR", {
      hour: "2-digit",
      minute: "2-digit"
    })
  };

  db.tv_chamada = chamada;
  db.tv_historico.unshift(chamada);
  db.tv_historico = db.tv_historico.slice(0, 10);

  writeDB(db);
  res.json(chamada);
});

app.get("/tv/chamada", (req, res) => {
  const db = readDB();

  res.json({
    chamada: db.tv_chamada,
    historico: db.tv_historico,
    avisos: db.avisos
  });
});

app.post("/tv/aviso", (req, res) => {
  const db = readDB();
  const texto = String(req.body.texto || "").trim();

  if (!texto) {
    return respostaErro(res, "Digite o aviso.");
  }

  db.avisos.unshift({
    id: Date.now(),
    texto,
    data: new Date().toISOString()
  });

  db.avisos = db.avisos.slice(0, 10);
  writeDB(db);

  res.json({ sucesso: true });
});

// ======================================================
// PÁGINA INICIAL E SERVIDOR
// ======================================================

app.get("/", (req, res) => {
  res.sendFile(path.join(FRONTEND_DIR, "index.html"));
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Respal iniciado na porta ${PORT}`);
});
