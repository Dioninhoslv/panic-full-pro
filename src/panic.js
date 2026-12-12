'use strict';
/**
 * Motor de leitura de Panic Full.
 * Regra de ouro: o diagnóstico vem SOMENTE da panicString + campo product.
 * Menções soltas no resto do arquivo (ANS2, NAND, nvme na lista de processos/
 * extensões) são ignoradas e reportadas em "sinais ignorados".
 * Precedencia: sensor nomeado > código SMC do modelo exato > AOP especifico
 * > NAND (so se ANS2/nvme na panicString) > SEP/baseband > watchdog sem sensor.
 *
 * Tabelas SMC conferidas em fontes publicas (2026-12-12):
 * - iFixit, "iPhone SMC Panic Assertion Failed":
 *   https://www.ifixit.com/Wiki/iPhone_SMC_Panic_Assertion_Failed
 * - NoPowerFix, analisador/tabela por modelo: https://nopowerfix.com/iphone/panic-log-analyzer/
 * Onde as fontes divergem, o código entra com confiança baixa e aviso.
 */

const PARTS = {
  frontal: {
    id: 'frontal', name: 'Flex frontal / sensor de proximidade',
    where: 'Topo da tela, junto do alto-falante auricular',
    photo: '/img/flex-frontal.jpg',
    photoCaption: 'Foto real: flex frontal do iPhone 14 Pro Max. Fonte: iphonebull.com',
    zone: { x: 50, y: 9, label: 'Flex frontal' },
    firstTest: 'Testar com um flex frontal conhecido bom conectado (desconectar não testa). Atenção: flex frontal novo perde True Tone e brilho automático.',
    tests: ['Perguntar o que foi reparado por último (troca de tela e o suspeito nº 1)', 'Inspecionar flex e conector com lupa: rasgo, pino torto, oxidação, mau encaixe', 'Testar com flex frontal conhecido bom conectado', 'Se não resolver, medir o conector na placa em modo diodo'],
  },
  carga: {
    id: 'carga', name: 'Flex de carga (dock)',
    where: 'Parte de baixo do aparelho, junto do conector de carga',
    photo: '/img/flex-carga.jpg',
    photoCaption: 'Foto real: flex de carga do iPhone 11 (modelo ilustrativo). Fonte: phonetastik.de',
    zone: { x: 50, y: 93, label: 'Flex de carga' },
    firstTest: 'Testar com flex de carga original/conhecido bom — copia paralela muitas vezes vem sem o barômetro e o defeito continua.',
    tests: ['Inspecionar flex e conector: rasgo, oxidação, mau encaixe', 'Testar com flex de carga original conhecido bom', 'Conferir se a copia instalada tem o sensor (barômetro)', 'Se não resolver, medir o conector na placa em modo diodo'],
  },
  power: {
    id: 'power', name: 'Flex do botão Power',
    where: 'Lateral superior, junto do flash (microfone traseiro mic2)',
    photo: '/img/flex-power.jpg',
    photoCaption: 'Foto real: flex do botão Power do iPhone 11 (modelo ilustrativo)',
    zone: { x: 86, y: 20, label: 'Flex Power' },
    firstTest: 'Testar com flex do botão Power conhecido bom conectado.',
    tests: ['Inspecionar flex e conector, dano de alavanca perto do conector', 'Testar com flex Power conhecido bom', 'Medir o conector em modo diodo (OL indica linha rompida)', 'Se a linha estiver aberta, pode ser a ligação entre as camadas da placa (sandwich)'],
  },
  bateria: {
    id: 'bateria', name: 'Bateria / conector da bateria',
    where: 'Centro do aparelho; conector na placa lógica',
    photo: '/img/bateria.jpg',
    photoCaption: 'Foto real: bateria do iPhone 11 (modelo ilustrativo)',
    zone: { x: 38, y: 55, label: 'Bateria' },
    firstTest: 'Reencaixar o conector da bateria e testar com outra bateria conhecida boa.',
    tests: ['Conferir encaixe e pinos do conector da bateria', 'Testar com bateria conhecida boa', 'Medir as linhas de dados da bateria no conector (modo diodo)'],
  },
  bobina: {
    id: 'bobina', name: 'Bobina de carga sem fio / MagSafe',
    where: 'Centro da tampa traseira',
    photo: '/img/bobina-magsafe.webp',
    photoCaption: 'Foto real: bobina MagSafe do iPhone 13 (modelo ilustrativo). Fonte: fixje.nl',
    zone: { x: 55, y: 48, label: 'Bobina MagSafe' },
    firstTest: 'Inspecionar o flex da bobina e o conector; testar com tampa/bobina conhecida boa (peça pareada pode exigir peça Apple + configuracao).',
    tests: ['Inspecionar flex da bobina: rasgo, oxidação, conector', 'Testar com bobina/tampa conhecida boa', 'Atenção ao pareamento do sensor da bobina em modelos recentes'],
  },
  placa: {
    id: 'placa', name: 'Placa lógica',
    where: 'Placa principal, lado direito do aparelho',
    photo: '/img/placa.jpg',
    photoCaption: 'Foto real: placa lógica do iPhone 14 Pro Max (modelo ilustrativo)',
    zone: { x: 78, y: 42, label: 'Placa lógica' },
    firstTest: 'Inspecionar conectores e medir linhas em modo diodo antes de condenar a placa.',
    tests: ['Inspecionar conectores FPC e componentes ao redor', 'Medir linhas do sensor em modo diodo', 'Procurar oxidação/curto e dano de queda'],
  },
  nand: {
    id: 'nand', name: 'Memória NAND / armazenamento (placa)',
    where: 'Chip de memória na placa lógica',
    photo: '/img/placa.jpg',
    photoCaption: 'Foto real: placa lógica do iPhone 14 Pro Max (modelo ilustrativo)',
    zone: { x: 78, y: 42, label: 'NAND (placa)' },
    firstTest: 'Confirmar com fonte de bancada e consumo; NAND e reparo de placa, não troca de flex.',
    tests: ['Conferir consumo na fonte e comportamento de boot', 'Inspecionar placa por oxidação/dano', 'Reparo de NAND/placa com especialista em microssolda'],
  },
  sandwich: {
    id: 'sandwich', name: 'Placa sandwich / giroscópio (placa inferior)',
    where: 'Ligação entre as duas camadas da placa lógica',
    photo: '/img/placa.jpg',
    photoCaption: 'Foto real: placa lógica do iPhone 14 Pro Max (modelo ilustrativo)',
    zone: { x: 78, y: 42, label: 'Sandwich (placa)' },
    firstTest: 'Histórico de queda forte reforca sandwich; confirmar medindo as linhas antes de separar as placas.',
    tests: ['Perguntar sobre queda forte', 'Medir linhas do sensor em modo diodo', 'Reball/separação do sandwich com especialista'],
  },
  software: {
    id: 'software', name: 'Provável software / iOS',
    where: 'Sem peça indicada pelo log',
    photo: null, photoCaption: null,
    zone: null,
    firstTest: 'Atualizar/restáurar o iOS e observar se o panic se repete; guardar os proximos logs.',
    tests: ['Atualizar o iOS', 'Se persistir, restáurar e testar sem backup', 'Coletar novos panic-full para comparar'],
  },
};

const MODELS = {
  'iPhone12,1': 'iPhone 11', 'iPhone12,3': 'iPhone 11 Pro', 'iPhone12,5': 'iPhone 11 Pro Max',
  'iPhone13,1': 'iPhone 12 mini', 'iPhone13,2': 'iPhone 12', 'iPhone13,3': 'iPhone 12 Pro', 'iPhone13,4': 'iPhone 12 Pro Max',
  'iPhone14,4': 'iPhone 13 mini', 'iPhone14,5': 'iPhone 13', 'iPhone14,2': 'iPhone 13 Pro', 'iPhone14,3': 'iPhone 13 Pro Max',
  'iPhone14,7': 'iPhone 14', 'iPhone14,8': 'iPhone 14 Plus', 'iPhone15,2': 'iPhone 14 Pro', 'iPhone15,3': 'iPhone 14 Pro Max',
  'iPhone15,4': 'iPhone 15', 'iPhone15,5': 'iPhone 15 Plus', 'iPhone16,1': 'iPhone 15 Pro', 'iPhone16,2': 'iPhone 15 Pro Max',
  'iPhone17,3': 'iPhone 16', 'iPhone17,4': 'iPhone 16 Plus', 'iPhone17,1': 'iPhone 16 Pro', 'iPhone17,2': 'iPhone 16 Pro Max',
};

// Tabelas SMC por família de modelo: código -> [peça, confiança, nota]
const SMC_TABLES = [
  { models: ['iPhone14,4'], label: 'iPhone 13 mini', codes: { 0x800: ['carga', 90], 0x1000: ['frontal', 90], 0x4000: ['bateria', 85], 0x400: ['sandwich', 85, 'Giroscópio na placa inferior'] } },
  { models: ['iPhone14,5', 'iPhone14,2', 'iPhone14,3'], label: 'iPhone 13 / 13 Pro / 13 Pro Max', codes: { 0x800: ['carga', 90], 0x1000: ['frontal', 90], 0x4000: ['bateria', 85] } },
  { models: ['iPhone14,7', 'iPhone14,8'], label: 'iPhone 14 / 14 Plus', codes: { 0x100000: ['carga', 90], 0x200000: ['frontal', 90], 0x400000: ['bobina', 90], 0x500000: ['bateria', 85, 'Comunicação da bateria'] } },
  { models: ['iPhone15,2', 'iPhone15,3'], label: 'iPhone 14 Pro / 14 Pro Max', codes: { 0x41: ['bateria', 90], 0x20000: ['sandwich', 85, 'Giroscópio/sandwich'], 0x40000: ['carga', 92], 0x80000: ['frontal', 92], 0x100000: ['power', 92], 0x10000: ['power', 45, 'Fontes divergem: tabelas antigas listam 0x10000 como Power; conte os zeros'] } },
  { models: ['iPhone15,4', 'iPhone15,5'], label: 'iPhone 15 / 15 Plus', codes: { 0xa1: ['bateria', 90], 0x80000: ['carga', 90], 0x100000: ['frontal', 90], 0x200000: ['bobina', 90] } },
  { models: ['iPhone16,1', 'iPhone16,2'], label: 'iPhone 15 Pro / 15 Pro Max', codes: { 0xa1: ['bateria', 90], 0x300000: ['carga', 88], 0x400000: ['bobina', 90], 0x200000: ['frontal', 55, 'Fontes divergem para este código no 15 Pro'] } },
  { models: ['iPhone17,1', 'iPhone17,2'], label: 'iPhone 16 Pro / 16 Pro Max', codes: { 0x300000: ['carga', 85] } },
];

const SENSORS = {
  mic1: ['carga', 92, 'Microfone inferior no flex de carga'],
  prs0: ['carga', 92, 'Barômetro no flex de carga'],
  mic2: ['power', 92, 'Microfone traseiro no flex do botão Power'],
  tg0b: ['bateria', 90, 'Sensor de temperatura/dados da bateria'],
  tg0v: ['bateria', 88, 'Dados da bateria (11 Pro/Pro Max: também pode envolver o flex de carga)'],
  tp3r: ['placa', 45, 'Sensor térmico raro; fontes com baixa confiança, pode ser placa/conector'],
};

function extract(text) {
  let product = null, osVersion = null, panicString = null, date = null;
  const lines = String(text || '').split('\n');
  // Formato .ips: 1a linha cabecalho JSON, resto corpo JSON
  try {
    const head = JSON.parse(lines[0]);
    if (head.os_version) osVersion = head.os_version;
    if (head.timestámp) date = head.timestámp;
    const body = JSON.parse(lines.slice(1).join('\n'));
    product = body.product || null;
    panicString = body.panicString || null;
    if (body.build) osVersion = osVersion || body.build;
    if (body.date) date = date || body.date;
  } catch (_) { /* texto colado */ }
  if (!product) {
    const m = String(text).match(/"product"\s*:\s*"([^"]+)"/) || String(text).match(/\b(iPhone\d+,\d+)\b/);
    if (m) product = m[1];
  }
  if (!panicString) {
    const m = String(text).match(/panic\(cpu[\s\S]{0,1200}/);
    panicString = m ? m[0].split('\n').slice(0, 6).join('\n') : String(text).slice(0, 2000);
  }
  return { product, osVersion, panicString, date };
}

function confidenceWord(n) { return n >= 80 ? 'Alta' : n >= 55 ? 'Média' : 'Baixa'; }

function analyze(text) {
  const { product, osVersion, panicString, date } = extract(text);
  const modelName = product ? (MODELS[product] || product) : null;
  const ps = panicString || '';
  const rest = String(text || '').replace(ps, '');

  const ignored = [];
  for (const term of ['ANS2', 'NAND', 'nvme', 'TAOC']) {
    const inPs = ps.includes(term);
    const countRest = rest.split(term).length - 1;
    if (!inPs && countRest > 0) {
      ignored.push(term === 'TAOC'
        ? 'TAOC aparece após "SMC BSC failure" no iOS novo e não e nome de peça.'
        : `${term} aparece ${countRest}x fora da linha do panic (lista de processos/extensões) — não e diagnóstico.`);
    }
  }

  const result = {
    product, modelName, osVersion, date,
    panicExcerpt: ps.split('\n').slice(0, 3).join(' ').slice(0, 400),
    parts: [], confidence: 0, confidenceWord: 'Baixa', evidence: [],
    alternatives: [], ignored, needsModel: false, family: 'desconhecida',
  };
  const addPart = (partId, conf, why) => {
    if (!result.parts.find((p) => p.id === partId)) {
      const p = PARTS[partId];
      result.parts.push({ ...p, confidence: conf, why });
    }
    result.confidence = Math.max(result.confidence, conf);
  };

  // 1) Sensor nomeado
  const missing = ps.match(/Missing sensor\(s\):\s*([A-Za-z0-9_ ]+)/i);
  if (missing) {
    result.family = 'sensor ausente (watchdog)';
    const names = missing[1].trim().split(/\s+/).filter(Boolean);
    result.evidence.push(`Linha do panic nomeia o(s) sensor(es) ausente(s): ${names.join(', ')}`);
    if (/thermalmonitord/i.test(ps)) result.evidence.push('Watchdog do thermalmonitord: o iOS reinicia porque o sensor não responde (ciclo de ~3 minutos).');
    for (const n of names) {
      const s = SENSORS[n.toLowerCase()];
      if (s) addPart(s[0], s[1], `${n}: ${s[2]}`);
      else result.evidence.push(`Sensor ${n} sem mapeamento confirmado — não chutar peça.`);
    }
    if (result.parts.length > 1) {
      result.alternatives.push('Dois sensores em peças diferentes somem juntos: os dois flex danificados/mal encaixados, oxidação nas linhas de dados ou conectores da placa.');
    }
    result.alternatives.push('Mesmo sensor ausente pode ser flex, conector ou placa — confirmar com peça conhecida boa.');
    result.confidenceWord = confidenceWord(result.confidence);
    return finish(result);
  }

  // 2) Código SMC sensor array
  const smc = ps.match(/sensor array[^:]*is\s*([0-9a-fx,\s]+)/i) || ps.match(/SMC (?:PANIC|BSC)[\s\S]{0,200}?(0x[0-9a-f]+|\b\d{3,}\b)/i);
  if (/SMC/i.test(ps) && smc) {
    result.family = 'SMC sensor array';
    let code = null;
    const nums = (smc[1].match(/0x[0-9a-f]+|\d+/gi) || []).map((v) => parseInt(v, /^0x/i.test(v) ? 16 : 10));
    code = nums.find((n) => n > 0);
    if (code) {
      result.evidence.push(`Código SMC ${code} decimal = 0x${code.toString(16)} no ${modelName || 'modelo não detectado'}.`);
      const table = SMC_TABLES.find((t) => product && t.models.includes(product));
      if (!table) {
        result.needsModel = true;
        result.evidence.push('O mesmo código significa peças diferentes em modelos diferentes. Informe o modelo exato do aparelho para decodificar — sem chutar.');
        result.confidence = 30;
        result.confidenceWord = 'Baixa';
        return finish(result);
      }
      if (table.codes[code]) {
        const [pid, conf, note] = table.codes[code];
        addPart(pid, conf, `Código 0x${code.toString(16)} na tabela do ${table.label}${note ? ' — ' + note : ''}`);
      } else {
        let restCode = code;
        const entries = Object.entries(table.codes)
          .map(([c, v]) => [parseInt(c, 10), v])
          .filter(([c]) => c > 0x100 && (c & (c - 1)) === 0) // so bits puros decompoem
          .sort((a, b) => b[0] - a[0]);
        for (const [c, [pid, conf, note]] of entries) {
          if ((restCode & c) === c) {
            addPart(pid, Math.min(conf, 88), `Bit 0x${c.toString(16)} do código combinado 0x${code.toString(16)} (${table.label})${note ? ' — ' + note : ''}`);
            restCode &= ~c;
          }
        }
        if (restCode > 0) result.evidence.push(`Parte do código (0x${restCode.toString(16)}) sem mapeamento confirmado neste modelo.`);
        if (!result.parts.length) result.evidence.push('Código sem mapeamento confirmado neste modelo — não chutar peça.');
      }
      result.alternatives.push('Flex, conector ou placa podem gerar o mesmo código — confirmar com peça conhecida boa.');
      result.confidenceWord = confidenceWord(result.confidence);
      return finish(result);
    }
  }

  // 3) AOP especifico
  if (/AOP PANIC/i.test(ps)) {
    result.family = 'AOP';
    if (/POWER/i.test(ps)) {
      addPart('power', 70, 'AOP NMI POWER aponta para flex Power/conjunto frontal');
      result.evidence.push('AOP PANIC com POWER na linha do panic.');
    } else {
      addPart('placa', 50, 'AOP generico: processador always-on/placa, baixa especificidade');
      result.evidence.push('AOP PANIC sem palavra-chave especifica.');
    }
    result.confidenceWord = confidenceWord(result.confidence);
    return finish(result);
  }

  // 4) NAND so se na panicString
  if (/\b(ANS2|ANS3|nvme|apcie|WKDMD)\b/i.test(ps)) {
    result.family = 'armazenamento (ANS2/nvme)';
    addPart('nand', 80, 'ANS2/nvme e a família principal na linha do panic');
    result.evidence.push('A linha do panic nomeia ANS2/nvme como família do defeito.');
    result.alternatives.push('Pode ser NAND, linha de dados ou placa — reparo de placa.');
    result.confidenceWord = confidenceWord(result.confidence);
    return finish(result);
  }

  // 5) SEP / baseband
  if (/\bSEP\b/.test(ps)) {
    result.family = 'SEP';
    addPart('placa', 60, 'SEP (Secure Enclave) na linha do panic: placa');
    result.confidenceWord = confidenceWord(result.confidence);
    return finish(result);
  }
  if (/baseband|modem/i.test(ps)) {
    result.family = 'baseband';
    addPart('placa', 65, 'Baseband/modem na linha do panic: placa/antenas');
    result.confidenceWord = confidenceWord(result.confidence);
    return finish(result);
  }

  // 6) Watchdog sem sensor = software
  if (/watchdog|thermalmonitord/i.test(ps)) {
    result.family = 'watchdog sem sensor';
    addPart('software', 65, 'Watchdog sem sensor ausente tende a software/iOS');
    result.evidence.push('Nenhum sensor nomeado e nenhum código SMC na linha do panic.');
    result.confidenceWord = confidenceWord(result.confidence);
    return finish(result);
  }

  result.evidence.push('Família do panic não reconhecida com seguranca a partir da linha principal.');
  result.confidence = 25;
  result.confidenceWord = 'Baixa';
  return finish(result);
}

function finish(r) {
  r.headline = r.needsModel
    ? 'Preciso do modelo exato para decodificar o código'
    : r.parts.length
      ? `O defeito mais provável é: ${r.parts.map((p) => p.name).join(' + ')}`
      : 'Não foi possível apontar a peça com seguranca';
  r.firstTest = r.parts[0] ? r.parts[0].firstTest : 'Coletar outro panic-full e conferir o modelo do aparelho.';
  return r;
}

module.exports = { analyze, PARTS, MODELS, SMC_TABLES };
