/**
 * The user's real diagram, verbatim from their README.
 *
 * Kept as a JS string (not a `.md` file) because the local transparent-encryption
 * driver rewrites `.md` bytes. This is the regression case for "```mermaid 转成了
 * 输入框，但图不出来" - flowchart with subgraphs, `direction`, `classDef`/`class`
 * and `<br/>` inside labels.
 */
export const USER_FLOWCHART = `flowchart TB
  subgraph W["OCSP 响应有效期窗口"]
    direction LR
    LU["lastUpdate"] --- TSW["Signing Timestamp"] --- NU["NextUpdate"]
  end

  subgraph C["证书有效期"]
    direction LR
    NB["notBefore"] --- TSC["Signing Timestamp"] --- NA["notAfter"]
  end

  R1["Rule 1：lastUpdate < Signing Timestamp < nextUpdate<br/>（签名时刻必须落在 OCSP 更新窗口内）"]
  R2["Rule 2：notBefore ≤ Signing Timestamp ≤ notAfter<br/>（签名时刻证书不得过期）"]

  W --> R1
  C --> R2

  classDef ok fill:#e7f7ec,stroke:#2f9e56,color:#14512c;
  classDef win fill:#fff7e6,stroke:#d9a441,color:#6b4a05;
  class R1,R2 ok;
  class W,C win;`;

/** Same diagram with the suspect features peeled off, to bisect the failure. */
export const BISECT = [
  { label: '完整原图', source: USER_FLOWCHART },
  { label: '去掉 classDef/class', source: USER_FLOWCHART.replace(/\n\n  classDef[\s\S]*$/, '') },
  { label: '去掉 <br/>', source: USER_FLOWCHART.replace(/<br\/>/g, ' ') },
  { label: '去掉 subgraph 的 direction', source: USER_FLOWCHART.replace(/^\s*direction LR\n/gm, '') },
  { label: '去掉 subgraph', source: 'flowchart TB\n  A["a"] --> B["b"]' },
  { label: '最小 flowchart', source: 'flowchart TB\n  A --> B' },
];
