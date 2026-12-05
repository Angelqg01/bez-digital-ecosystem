# Estudio: sociedad matriz en Delaware («Delaware flip») para captar en Estados Unidos

**Fecha:** 2026-12-05 · **Pregunta de Yoel:** ¿creamos la matriz de Delaware para abrir
Regulation A+ en EE. UU.?
**Relacionado:** `reports/CAMPANA_INTERNACIONAL_EEUU_ORIENTE_ASIA_2027.md` (§1-2),
`reports/PLAN_ID_POSCUANTICO_2027-2029.md` (§16-17, financiación y fundación).

> No es asesoramiento legal ni fiscal. Las conclusiones dependen de normas que hay que
> confirmar con un despacho estadounidense, uno español (mercantil, fiscal e inversiones
> extranjeras) y, para la parte fiscal española, con una consulta vinculante a la DGT.

---

## 0. Respuesta corta

**No hacer la matriz de Delaware ahora. Revisarlo en la Serie A.** Tres motivos:

1. **La matriz de Delaware por sí sola no abre Regulation A+.** La SEC exige que el emisor esté
   constituido en EE. UU. o Canadá **y** que su sede principal esté allí, entendida como el lugar
   desde el que sus directivos dirigen, controlan y coordinan la empresa. Con la dirección en
   Algeciras, BeZhas no podría usar Regulation A+ aunque tuviera una sociedad en Delaware. Haría
   falta un consejero delegado o presidente que dirija la empresa desde EE. UU.
2. **Puede costar justo la financiación europea del plan de I+D.** Las convocatorias de Horizonte
   Europa sobre criptografía resistente a la computación cuántica (Clúster 3) aplican el
   artículo 22.5: excluyen a las entidades controladas directa o indirectamente desde países no
   elegibles. EE. UU. no lo es. Con una matriz estadounidense, la sociedad española quedaría
   controlada desde EE. UU. y fuera de esas convocatorias (1,4 M€ previstos).
3. **Hoy no aporta lo que cuesta.** La vía principal de la campaña en EE. UU. (Regla 506(c) y
   Regulation S, inversores acreditados) funciona con la sociedad española tal cual.

**Lo que sí aporta la matriz** (y por eso se revisa más adelante): acceso a Regulation
Crowdfunding (5 M$ / 12 meses, basta con estar constituida en EE. UU.), la estructura que
prefieren muchos fondos estadounidenses, y la posible exención fiscal de las ganancias para
inversores de EE. UU. (QSBS).

---

## 1. Qué es exactamente

```
 Hoy                               Después del flip
 ───                               ────────────────
 Socios (Yoel, …)                  Socios (Yoel, …) + inversores de EE. UU.
       │                                  │
 BeZhas S.L. (España)              BeZhas Inc. (Delaware)   ← aquí entran los inversores
   · código, contratos,                   │ 100 %
     clientes, BEZ, Safe           BeZhas S.L. (España)      ← sigue operando, empleados, IP*
                                   Fundación BeZhas I+D (España, independiente)
```

Los socios aportan sus participaciones de la S.L. a la nueva sociedad de Delaware a cambio de
acciones de esta («canje de valores»). La S.L. sigue existiendo como filial. *La propiedad
intelectual puede quedarse en España o trasladarse; trasladarla tiene coste fiscal (§4).

---

## 2. Qué abre en Estados Unidos

| Vía | ¿Necesita la matriz? | ¿Basta con la matriz? | Comentario |
|---|---|---|---|
| Regla 506(c) / 506(b) de Regulation D | No | — | Funciona con la S.L. |
| Regulation S (resto del mundo) | No | — | Funciona con la S.L. |
| **Regulation Crowdfunding** (5 M$ / 12 meses, público minorista) | Sí: el emisor debe estar constituido en EE. UU. | **Sí**, en principio | La SEC cuenta juntas las entidades controladas; explicar la relación con la filial española |
| **Regulation A+ nivel 2** (75 M$ / 12 meses) | Sí | **No**: además, sede principal en EE. UU. o Canadá (dirección desde allí) | Requiere un directivo principal en EE. UU., cuentas auditadas y aprobación de la SEC |
| Regulation Crypto Assets (propuesta de agosto 2026) | A confirmar cuando sea norma final | — | Propuesta; no planificar sobre ella |
| Preferencia de fondos de capital riesgo de EE. UU. | Muchos la piden en la Serie A | Sí | Es habitual que el inversor líder pague el flip como condición de la ronda |

---

## 3. Efectos en Europa (lo que se pierde o se complica)

| Área | Efecto | Gravedad |
|---|---|---|
| **Horizonte Europa, criptografía poscuántica y cuántica** | Las convocatorias con restricción del artículo 22.5 excluyen a entidades controladas desde países no elegibles. La S.L. quedaría controlada desde EE. UU. | **Alta**: el plan cuenta con 1,4 M€ de subvenciones europeas |
| Europa Digital (ciberseguridad) | Restricciones similares de control en convocatorias sensibles | Alta, a confirmar por convocatoria |
| **Control de inversiones extranjeras en España** (Ley 19/2003, art. 7 bis; RD 571/2023) | La ciberseguridad está entre las tecnologías críticas. Que una sociedad no europea tome el control de una empresa española de ese ámbito puede requerir **autorización previa** del Gobierno, aunque los dueños finales sean españoles (umbrales y exenciones a verificar) | Alta: sin autorización la operación puede ser inválida y sancionable |
| Deducción del 50 % en IRPF para ángeles españoles (Ley 28/2022) | Se aplica a la inversión en la sociedad española; invertir en la matriz de Delaware no la daría (a confirmar) | Media: argumento de venta en España |
| Certificación ENISA y préstamos CDTI/ENISA | La S.L. sigue siendo española; hay que comprobar cómo afecta pertenecer a un grupo extranjero a los requisitos | Media, a confirmar |
| Clientes del sector público y argumento de «soberanía europea» | Una capa criptográfica de una empresa controlada desde EE. UU. pesa en licitaciones públicas y en el discurso de autonomía estratégica europea | Media, comercial |
| MiCA y BEZ | El emisor del token sigue siendo la S.L.; sin cambio de fondo | Baja |

**Mitigación parcial:** la **fundación** de I+D (plan §17) es una entidad española independiente,
no controlada por la matriz. Puede presentarse a las convocatorias restringidas en lugar de la
sociedad. Para que funcione, la independencia tiene que ser real (patronato propio, sin control
de la sociedad ni de la matriz) y cumplir la definición de control de cada convocatoria.

---

## 4. Fiscalidad (resumen; requiere asesor y consulta a la DGT)

**En España**
- El canje de participaciones por acciones de la sociedad de Delaware puede tributar como
  ganancia patrimonial para los socios salvo que se aplique el régimen especial de
  reestructuraciones (régimen FEAC, Ley 27/2014). Su aplicación a una sociedad adquirente fuera
  de la UE no está clara, y Hacienda y el TEAC lo vigilan: en noviembre de 2024 el TEAC denegó el
  régimen en una aportación de participaciones por la cláusula antiabuso. **Pedir consulta
  vinculante antes de hacer nada.**
- Trasladar la propiedad intelectual a EE. UU. sería una transmisión a valor de mercado
  (tributa en España). Lo habitual es dejarla en la S.L. y licenciarla.
- Dividendos de la S.L. a la matriz: retención según el convenio España-EE. UU. (puede ser 0 %
  o reducida si se cumplen requisitos de participación y del convenio).

**En Estados Unidos**
- La matriz presenta declaraciones federales y, por tener una filial extranjera controlada,
  formularios informativos con sanciones elevadas si faltan; puede tener que tributar por parte
  de los beneficios de la filial española (régimen de rentas de filiales extranjeras controladas).
- **Ventaja para inversores de EE. UU.:** las acciones de una C-corp pueden dar derecho a
  excluir la ganancia al vender (sección 1202, «QSBS»), con requisitos de antigüedad y tamaño
  ampliados en 2025. Hay que confirmar si se cumplen con la operación en España.

---

## 5. Coste orientativo (estimación sin presupuesto)

| Partida | Una vez | Cada año |
|---|---|---|
| Abogados de EE. UU. (constitución, canje, documentos de la ronda) | 25.000-60.000 € | — |
| Abogados y asesores fiscales en España (canje, consulta DGT, inversiones extranjeras) | 30.000-80.000 € | — |
| Informe de valoración para el canje | 5.000-15.000 € | — |
| Impuesto de franquicia de Delaware, agente registrado | — | 1.000-5.000 € |
| Contabilidad y declaraciones fiscales en EE. UU., consolidación | — | 15.000-40.000 € |
| Auditoría (exigida por Regulation CF por encima de ciertos importes y por Regulation A+) | — | 20.000-60.000 € |
| **Total** | **≈60.000-155.000 €** | **≈36.000-105.000 €** |

Plazo: 3-6 meses, sumando la consulta a la DGT y, si hace falta, la autorización de inversión
extranjera.

Regulation A+, aparte: 250.000 € a más de 1 M€ y 6-12 meses, más el coste de tener la dirección
en EE. UU.

---

## 6. Opciones

| Opción | Qué es | A favor | En contra |
|---|---|---|---|
| **A. Sin matriz (recomendada para 2027)** | Captar en EE. UU. con la S.L. por 506(c) y Regulation S | Barato y rápido; conserva Horizonte Europa, ENISA, deducción del 50 % y el discurso europeo | Sin Regulation CF ni A+; algunos fondos de EE. UU. no invertirán |
| **B. Flip completo** | Delaware compra el 100 % de la S.L. | Regulation CF; fondos de EE. UU.; QSBS | Riesgo de perder convocatorias europeas restringidas; autorización de inversión extranjera; coste fiscal y anual; **no abre Regulation A+** sin dirección en EE. UU. |
| **C. Filial en EE. UU.** | BeZhas Inc. como filial comercial de la S.L. | Presencia comercial y contratos en EE. UU.; control sigue en España | No sirve para captar en la matriz; captar en la filial crea socios minoritarios con intereses distintos |
| **D. Flip condicionado** | Se hace solo si un inversor líder de EE. UU. lo exige en la Serie A y paga su coste | El coste lo asume quien lo pide; se decide con datos | Hay que preparar desde ya la documentación para que sea rápido |
| **E. Regulation A+ «de verdad»** | Flip + directivo principal en EE. UU. + auditoría | Hasta 75 M$ al año de minoristas | El más caro; cambia la empresa (dirección y sede en EE. UU.) |

**Recomendación:** **A en 2027 + preparar D.** Reconsiderar **E** solo si en 2028 hay ingresos en
EE. UU. y un directivo dispuesto a dirigir desde allí.

---

## 7. Qué preparar ya, aunque no se haga el flip

1. Tabla de capitalización limpia y pacto de socios con cláusula que permita una
   reorganización futura (canje) sin bloquear a minoritarios.
2. Constituir la **fundación** con independencia real: es lo que protege la financiación europea
   en cualquier escenario.
3. Propiedad intelectual registrada y cedida a la S.L. (contratos con todos los que han
   contribuido al código).
4. Cuentas auditadas de 2026: las piden los fondos de EE. UU., Regulation CF/A+ y el folleto europeo.
5. Consulta previa con un despacho sobre control de inversiones extranjeras, porque también
   afecta a la entrada de fondos de EE. UU., Golfo y Asia en la S.L. si superan ciertos porcentajes.

---

## 8. Preguntas para los despachos

**EE. UU.**
1. ¿Puede BeZhas Inc. usar Regulation CF con toda la actividad en España? ¿Cómo se cuentan los
   límites con la filial?
2. ¿Qué haría falta exactamente para cumplir el requisito de sede principal de Regulation A+?
3. ¿Se cumplirían los requisitos de QSBS con la operación en España?
4. ¿Qué exigiría Regulation Crypto Assets a un emisor extranjero si se aprueba?

**España**
1. ¿Se aplica el régimen FEAC al canje con una sociedad de Delaware? (consulta vinculante)
2. ¿Necesita autorización previa la entrada de una matriz estadounidense o de fondos no europeos
   por encima de ciertos porcentajes, dado que BeZhas trabaja en ciberseguridad?
3. ¿Mantiene la S.L. la certificación de empresa emergente dentro de un grupo extranjero?
4. ¿Cómo se define el control para las convocatorias restringidas de Horizonte Europa y Europa
   Digital, y qué tiene que cumplir la fundación para presentarse?

---

## 9. Fuentes

- SEC, guía de Regulation A para emisores: https://www.sec.gov/resources-small-businesses/small-business-compliance-guides/regulation-guidance-issuers
- Interpretación 182.03 de la SEC sobre la sede principal (vía PwC Viewpoint): https://viewpoint.pwc.com/dt/us/en/sec/cdis/cdis_US/securities_act_rules__1_US/questions_and_answer__14_US/section_182_rules_25_US.html
- eCFR, Regla 251 de Regulation A: https://www.ecfr.gov/current/title-17/chapter-II/part-230/subject-group-ECFR68d879261fb42fb
- SEC, guía de Regulation Crowdfunding: https://www.sec.gov/resources-small-businesses/regulation-crowdfunding-guidance-issuers
- eCFR, Regla 100 de Regulation Crowdfunding: https://www.ecfr.gov/current/title-17/chapter-II/part-227/subpart-A/section-227.100
- Wefunder, empresas internacionales y Regulation CF: https://wefunder.com/articles/can-international-companies-use-reg-cf
- Luxinnovation, restricciones de Horizonte Europa por activos estratégicos (art. 22.5): https://www.luxinnovation.lu/news/horizon-europe-eligibility-specificities-linked-to-the-notion-of-the-union-strategic-assets-interests-autonomy-or-security
- ERC, temas restringidos del programa de trabajo 2026-2027: https://erc.europa.eu/system/files/2026-07/Restricted-topics-in-HE-main-2026-2027-WP.pdf
- Ministerio francés, ficha práctica sobre restricciones de propiedad y control en Horizonte Europa: https://www.horizon-europe.gouv.fr/sites/default/files/2026-07/fiche-pratique-he-restrictions-de-propri-t-et-contr-le-12828.pdf
- BOE, Real Decreto 571/2023 de inversiones exteriores: https://www.boe.es/eli/es/rd/2023/07/04/571/con
- Clifford Chance, régimen de control de inversión extranjera en España: https://financialmarketstoolkit.cliffordchance.com/content/dam/cliffordchance/briefings/2023/07/Consolidación definitva régimen control inversión extranjera directa en España.pdf
- Stripe, qué es un Delaware flip: https://stripe.com/es/resources/more/what-is-a-delaware-flip
- TEAC, resolución RG 8869/2021 (régimen FEAC denegado): https://fiscal-impuestos.com/sites/fiscal-impuestos.com/files/RG-8869-2021_0.pdf

**Sin fuente verificada en esta búsqueda** (conocimiento general, confirmar): umbrales y exenciones
exactos del control de inversiones extranjeras, retenciones del convenio España-EE. UU., reglas de
QSBS tras la reforma de 2025, requisitos de auditoría de Regulation CF y efectos en la certificación
ENISA. Los costes son estimaciones de mercado.

> El repositorio de GitHub es público: no subir este documento mientras lo sea.
