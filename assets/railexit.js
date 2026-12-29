(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.RailExit = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CONFIG = {
    isPro: false,
    proPriceUsd: 19,
    unlockPrefix: 'RAIL-PRO-'
  };

  // High-impact file-only fields that stop applying after 2027-01-01 if not saved on the service or migrated to IaC
  const RISK_MAP = {
    'deploy.startCommand': { severity: 'high', impact: 'Container falls back to saved service start command or image CMD.' },
    'deploy.preDeployCommand': { severity: 'high', impact: 'Database migrations or pre-deploy hooks defined only in file stop running.' },
    'deploy.healthcheckPath': { severity: 'high', impact: 'Zero-downtime healthcheck reverts to saved service setting or none.' },
    'deploy.cronSchedule': { severity: 'high', impact: 'Cron schedule stops updating from repo config.' },
    'deploy.numReplicas': { severity: 'med', impact: 'Replica count falls back to service-stored count.' },
    'deploy.restartPolicyType': { severity: 'med', impact: 'Restart policy reverts to service default.' },
    'deploy.sleepApplication': { severity: 'med', impact: 'App sleep behavior reverts to service setting.' },
    'build.builder': { severity: 'high', impact: 'Builder choice (DOCKERFILE / NIXPACKS / RAILPACK) reverts to saved service setting.' },
    'build.dockerfilePath': { severity: 'high', impact: 'Custom Dockerfile path stops applying unless saved on service.' },
    'build.buildCommand': { severity: 'med', impact: 'Custom build command falls back to service setting.' },
    'build.watchPatterns': { severity: 'med', impact: 'Monorepo watch filters stop applying from file.' }
  };

  const SAMPLE_TOML = [
    '[build]',
    'builder = "DOCKERFILE"',
    'dockerfilePath = "apps/api/Dockerfile"',
    'watchPatterns = ["apps/api/**", "packages/shared/**"]',
    '',
    '[deploy]',
    'preDeployCommand = "npx prisma migrate deploy"',
    'startCommand = "node dist/server.js"',
    'healthcheckPath = "/healthz"',
    'healthcheckTimeout = 60',
    'numReplicas = 2',
    'restartPolicyType = "ON_FAILURE"',
    'restartPolicyMaxRetries = 5'
  ].join('\n');

  const SAMPLE_JSON = JSON.stringify({
    '$schema': 'https://railway.app/railway.schema.json',
    build: {
      builder: 'NIXPACKS',
      buildCommand: 'npm run build:worker',
      watchPatterns: ['apps/worker/**']
    },
    deploy: {
      startCommand: 'node dist/worker.js',
      cronSchedule: '*/15 * * * *',
      restartPolicyType: 'ALWAYS'
    }
  }, null, 2);

  function parseSimpleToml(src) {
    const out = {};
    let section = '';
    String(src || '').split(/\r?\n/).forEach(function (raw) {
      const line = raw.replace(/#.*$/, '').trim();
      if (!line) return;
      const secM = line.match(/^\[([^\]]+)\]$/);
      if (secM) {
        section = secM[1].trim();
        if (!out[section]) out[section] = {};
        return;
      }
      const kvM = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/);
      if (!kvM) return;
      const k = kvM[1].trim();
      const vRaw = kvM[2].trim();
      let val;
      try {
        val = JSON.parse(vRaw);
      } catch (e) {
        if (vRaw === 'true') val = true;
        else if (vRaw === 'false') val = false;
        else if (!isNaN(Number(vRaw))) val = Number(vRaw);
        else val = vRaw.replace(/^['"]|['"]$/g, '');
      }
      if (section) {
        out[section][k] = val;
      } else {
        out[k] = val;
      }
    });
    return out;
  }

  function parseConfigText(text, fileName) {
    const trimmed = String(text || '').trim();
    if (!trimmed) return { fileName: fileName || 'railway.toml', format: 'empty', data: {}, error: null };
    if (trimmed.startsWith('{')) {
      try {
        return { fileName: fileName || 'railway.json', format: 'json', data: JSON.parse(trimmed), error: null };
      } catch (e) {
        return { fileName: fileName || 'railway.json', format: 'json', data: {}, error: e.message };
      }
    }
    return { fileName: fileName || 'railway.toml', format: 'toml', data: parseSimpleToml(trimmed), error: null };
  }

  function auditFiles(fileObjs) {
    const findings = [];
    const parsedFiles = [];

    (fileObjs || []).forEach(function (f) {
      const parsed = parseConfigText(f.text, f.name);
      parsedFiles.push(parsed);
      if (parsed.error) {
        findings.push({
          file: parsed.fileName,
          key: 'parse_error',
          value: parsed.error,
          severity: 'high',
          impact: 'Invalid syntax in config file.'
        });
        return;
      }
      ['build', 'deploy'].forEach(function (sec) {
        const block = parsed.data && parsed.data[sec];
        if (!block || typeof block !== 'object') return;
        Object.keys(block).forEach(function (k) {
          const fullKey = sec + '.' + k;
          const meta = RISK_MAP[fullKey] || {
            severity: 'low',
            impact: 'Verify this setting is either saved on the service or migrated into .railway/railway.ts.'
          };
          findings.push({
            file: parsed.fileName,
            key: fullKey,
            value: Array.isArray(block[k]) ? JSON.stringify(block[k]) : String(block[k]),
            severity: meta.severity,
            impact: meta.impact
          });
        });
      });
    });

    return {
      files: parsedFiles,
      findings: findings,
      summary: {
        fileCount: parsedFiles.length,
        totalSettings: findings.length,
        highRisk: findings.filter(function (x) { return x.severity === 'high'; }).length,
        medRisk: findings.filter(function (x) { return x.severity === 'med'; }).length
      }
    };
  }

  function buildRailwayTsPreview(audit) {
    const first = audit.files && audit.files[0];
    const data = (first && first.data) || {};
    const lines = [
      '// Preview outline for .railway/railway.ts (generated offline by RailExit)',
      '// Run official CLI: `railway config migrate` to generate the exact schema for your project.',
      'import { service } from "@railway/sdk";',
      '',
      'export default service({',
      '  // File audited: ' + (first ? first.fileName : 'railway.toml'),
      '  build: ' + JSON.stringify(data.build || {}, null, 2).replace(/\n/g, '\n  ') + ',',
      '  deploy: ' + JSON.stringify(data.deploy || {}, null, 2).replace(/\n/g, '\n  '),
      '});'
    ];
    return lines.join('\n');
  }

  function buildCutoverMd(audit) {
    const s = audit.summary;
    const lines = [
      '# RailExit — Railway Config-as-Code Cutover Checklist (Hard Cutoff: 2027-01-01)',
      '',
      '## Audit Summary',
      '- Files Scanned: ' + s.fileCount,
      '- Settings Found: ' + s.totalSettings + ' (' + s.highRisk + ' high-impact, ' + s.medRisk + ' medium-impact)',
      '',
      '## Official Cutover Sequence (Do NOT delete railway.json / railway.toml before cutover)',
      '1. `railway config migrate` — discovers `railway.json` / `railway.toml` and generates `.railway/railway.ts` (GA).',
      '2. Review every high-impact setting below (`startCommand`, `preDeployCommand`, `healthcheckPath`, `dockerfilePath`, `cronSchedule`) against your service.',
      '3. `railway config migrate cutover` — switch the service from legacy Config as Code to IaC.',
      '4. Run `plan` / `apply` and verify deployment health before removing legacy config files.',
      '',
      '## Audited Settings',
      '| File | Setting | Value | Risk |',
      '|---|---|---|---|'
    ];
    audit.findings.forEach(function (f) {
      lines.push('| ' + f.file + ' | `' + f.key + '` | `' + f.value.replace(/\|/g, '\\|') + '` | ' + f.severity.toUpperCase() + ' |');
    });
    return lines.join('\n');
  }

  function csvEsc(v) {
    const s = String(v === undefined || v === null ? '' : v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function buildCsv(audit) {
    const lines = ['File,Setting,Value,Risk,PostCutoffImpact'];
    audit.findings.forEach(function (f) {
      lines.push([f.file, f.key, f.value, f.severity, f.impact].map(csvEsc).join(','));
    });
    return lines.join('\n');
  }

  function buildIcs() {
    return [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//RailExit//Railway Config Cutoff//EN',
      'BEGIN:VEVENT',
      'UID:railexit-cutoff-20270101@offline',
      'DTSTART;VALUE=DATE:20270101',
      'SUMMARY:Railway Config as Code (railway.json/railway.toml) Hard Cutoff',
      'DESCRIPTION:Legacy services stop reading railway.json/railway.toml (no timezone specified). Run railway config migrate + cutover before Jan 1, 2027.',
      'END:VEVENT',
      'END:VCALENDAR'
    ].join('\r\n');
  }


  return {
    CONFIG: CONFIG,
    SAMPLE_TOML: SAMPLE_TOML,
    SAMPLE_JSON: SAMPLE_JSON,
    parseConfigText: parseConfigText,
    auditFiles: auditFiles,
    buildRailwayTsPreview: buildRailwayTsPreview,
    buildCutoverMd: buildCutoverMd,
    buildCsv: buildCsv,
    buildIcs: buildIcs
  };
});

// Browser UI binding
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.addEventListener('DOMContentLoaded', function () {
    const api = window.RailExit;
    if (!api) return;
    const $ = function (id) { return document.getElementById(id); };
    let unlocked = (typeof window !== "undefined" && !!window.RAIL_EXIT_CONFIG && window.RAIL_EXIT_CONFIG.offlinePro === true);
    let lastAudit = null;

    function runAudit(fileObjs) {
      lastAudit = api.auditFiles(fileObjs);
      const s = lastAudit.summary;
      $('stFiles').textContent = s.fileCount;
      $('stTotal').textContent = s.totalSettings;
      $('stHigh').textContent = s.highRisk;
      $('stMed').textContent = s.medRisk;

      $('tsPreview').value = api.buildRailwayTsPreview(lastAudit);

      const tbody = $('riskTableBody');
      tbody.innerHTML = '';
      lastAudit.findings.forEach(function (f) {
        const cls = f.severity === 'high' ? 'err' : (f.severity === 'med' ? 'warn' : 'ok');
        const tr = document.createElement('tr');
        tr.innerHTML =
          '<td><code>' + f.file + '</code></td>' +
          '<td><code>' + f.key + '</code></td>' +
          '<td><code>' + f.value + '</code></td>' +
          '<td><span class="pill ' + cls + '">' + f.severity.toUpperCase() + '</span></td>' +
          '<td style="font-size:12.5px;color:#9fb0d6;">' + f.impact + '</td>';
        tbody.appendChild(tr);
      });
    }

    function dl(name, txt, mime) {
      const blob = new Blob([txt], { type: mime || 'text/plain;charset=utf-8' });
      const u = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = u; a.download = name;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      URL.revokeObjectURL(u);
    }

    $('btnSampleToml').addEventListener('click', function () {
      $('cfgInput').value = api.SAMPLE_TOML;
      runAudit([{ name: 'apps/api/railway.toml', text: api.SAMPLE_TOML }]);
    });
    $('btnSampleJson').addEventListener('click', function () {
      $('cfgInput').value = api.SAMPLE_JSON;
      runAudit([{ name: 'apps/worker/railway.json', text: api.SAMPLE_JSON }]);
    });
    $('btnAudit').addEventListener('click', function () {
      const txt = $('cfgInput').value.trim();
      if (!txt) return;
      runAudit([{ name: txt.startsWith('{') ? 'railway.json' : 'railway.toml', text: txt }]);
    });

    $('fileInput').addEventListener('change', function () {
      const files = Array.from(this.files || []);
      if (!files.length) return;
      const allowed = unlocked ? files : files.slice(0, 1);
      if (!unlocked && files.length > 1) {
        $('pro-feature-note').textContent = 'Free tier audits 1 config file at a time. Unlock Pro for monorepo multi-file batch audit.';
      }
      Promise.all(allowed.map(function (f) {
        return f.text().then(function (t) { return { name: f.name, text: t }; });
      })).then(function (objs) {
        $('cfgInput').value = objs[0].text;
        runAudit(objs);
      });
    });

    $('btnExportMd').addEventListener('click', function () {
      if (!lastAudit) return;
      dl('railway-cutover-checklist.md', api.buildCutoverMd(lastAudit), 'text/markdown;charset=utf-8');
    });
    $('btnExportCsv').addEventListener('click', function () {
      if (!lastAudit) return;
      if (!unlocked) {
        $('pro-feature-note').textContent = 'Multi-service CSV risk matrix is a Pro feature. Get the Pro offline package.';
        return;
      }
      dl('railexit-risk-matrix.csv', api.buildCsv(lastAudit), 'text/csv;charset=utf-8');
    });
    $('btnExportIcs').addEventListener('click', function () {
      if (!unlocked) {
        $('pro-feature-note').textContent = '.ics cutoff reminder is a Pro feature. Get the Pro offline package.';
        return;
      }
      dl('railway-cutoff-2027-01-01.ics', api.buildIcs(), 'text/calendar;charset=utf-8');
    });


  });
}

;(function () {
  function renderProPurchase() {
    var cfg = window.RAIL_EXIT_CONFIG || {};
    var box = document.getElementById("pro-purchase");
    if (!box) return;
    var price = cfg.proPriceLabel || ("$" + (cfg.proPriceUsd || cfg.priceUsd));
    if (!/one[ -]?time/i.test(price)) price += " one-time";
    document.getElementById("pro-purchase-price").textContent = price;
    var target = document.getElementById("pro-checkout");
    target.textContent = "";
    var url = typeof cfg.checkoutUrl === "string" ? cfg.checkoutUrl.trim() : "";
    if (url && /^https:\/\//i.test(url)) {
      var link = document.createElement("a");
      link.id = "pro-get-link";
      link.className = "btn";
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Get Pro";
      target.appendChild(link);
    } else {
      target.textContent = "Coming soon on SellApp";
    }
    if (cfg.offlinePro === true) {
      target.textContent = "You are using the Pro offline package.";
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", renderProPurchase);
  else renderProPurchase();
})();
