import type { INodeType } from "@notch/workflow";
import aggregateYaml from "./aggregate/action.yaml";
import aggregateNode from "./aggregate/code/index.ts";
import codeYaml from "./code/action.yaml";
import codeNode from "./code/code/index.ts";
import compareDatasetsYaml from "./compareDatasets/action.yaml";
import compareDatasetsNode from "./compareDatasets/code/index.ts";
import cryptoYaml from "./crypto/action.yaml";
import cryptoNode from "./crypto/code/index.ts";
import execYaml from "./exec/action.yaml";
import execNode from "./exec/code/index.ts";
import executeWorkflowYaml from "./executeWorkflow/action.yaml";
import executeWorkflowNode from "./executeWorkflow/code/index.ts";
import filesYaml from "./files/action.yaml";
import filesNode from "./files/code/index.ts";
import filterYaml from "./filter/action.yaml";
import filterNode from "./filter/code/index.ts";
import htmlExtractYaml from "./htmlExtract/action.yaml";
import htmlExtractNode from "./htmlExtract/code/index.ts";
import httpRequestYaml from "./httpRequest/action.yaml";
import httpRequestNode from "./httpRequest/code/index.ts";
import ifYaml from "./if/action.yaml";
import ifNode from "./if/code/index.ts";
import limitYaml from "./limit/action.yaml";
import limitNode from "./limit/code/index.ts";
import manualYaml from "./manual/action.yaml";
import manualNode from "./manual/code/index.ts";
import mergeYaml from "./merge/action.yaml";
import mergeNode from "./merge/code/index.ts";
import removeDuplicatesYaml from "./removeDuplicates/action.yaml";
import removeDuplicatesNode from "./removeDuplicates/code/index.ts";
import respondToWebhookYaml from "./respondToWebhook/action.yaml";
import respondToWebhookNode from "./respondToWebhook/code/index.ts";
import rssFeedReadYaml from "./rssFeedRead/action.yaml";
import rssFeedReadNode from "./rssFeedRead/code/index.ts";
import scheduleYaml from "./schedule/action.yaml";
import scheduleNode from "./schedule/code/index.ts";
import setYaml from "./set/action.yaml";
import setNode from "./set/code/index.ts";
import sortYaml from "./sort/action.yaml";
import sortNode from "./sort/code/index.ts";
import splitOutYaml from "./splitOut/action.yaml";
import splitOutNode from "./splitOut/code/index.ts";
import stopAndErrorYaml from "./stopAndError/action.yaml";
import stopAndErrorNode from "./stopAndError/code/index.ts";
import switchYaml from "./switch/action.yaml";
import switchNode from "./switch/code/index.ts";
import waitYaml from "./wait/action.yaml";
import waitNode from "./wait/code/index.ts";
import webhookYaml from "./webhook/action.yaml";
import webhookNode from "./webhook/code/index.ts";

export {
  aggregateNode,
  codeNode,
  compareDatasetsNode,
  cryptoNode,
  execNode,
  executeWorkflowNode,
  filesNode,
  filterNode,
  htmlExtractNode,
  httpRequestNode,
  ifNode,
  limitNode,
  manualNode,
  mergeNode,
  removeDuplicatesNode,
  respondToWebhookNode,
  rssFeedReadNode,
  scheduleNode,
  setNode,
  sortNode,
  splitOutNode,
  stopAndErrorNode,
  switchNode,
  waitNode,
  webhookNode,
};

/** Compiled list of all 25 built-in nodes and their `action.yaml` objects. */
export const bundledBaseNodes: ReadonlyArray<{
  name: string;
  schema: unknown;
  node: INodeType;
}> = [
  { name: "aggregate", schema: aggregateYaml, node: aggregateNode },
  { name: "code", schema: codeYaml, node: codeNode },
  {
    name: "compareDatasets",
    schema: compareDatasetsYaml,
    node: compareDatasetsNode,
  },
  { name: "crypto", schema: cryptoYaml, node: cryptoNode },
  { name: "exec", schema: execYaml, node: execNode },
  {
    name: "executeWorkflow",
    schema: executeWorkflowYaml,
    node: executeWorkflowNode,
  },
  { name: "files", schema: filesYaml, node: filesNode },
  { name: "filter", schema: filterYaml, node: filterNode },
  { name: "htmlExtract", schema: htmlExtractYaml, node: htmlExtractNode },
  { name: "httpRequest", schema: httpRequestYaml, node: httpRequestNode },
  { name: "if", schema: ifYaml, node: ifNode },
  { name: "limit", schema: limitYaml, node: limitNode },
  { name: "manual", schema: manualYaml, node: manualNode },
  { name: "merge", schema: mergeYaml, node: mergeNode },
  {
    name: "removeDuplicates",
    schema: removeDuplicatesYaml,
    node: removeDuplicatesNode,
  },
  {
    name: "respondToWebhook",
    schema: respondToWebhookYaml,
    node: respondToWebhookNode,
  },
  { name: "rssFeedRead", schema: rssFeedReadYaml, node: rssFeedReadNode },
  { name: "schedule", schema: scheduleYaml, node: scheduleNode },
  { name: "set", schema: setYaml, node: setNode },
  { name: "sort", schema: sortYaml, node: sortNode },
  { name: "splitOut", schema: splitOutYaml, node: splitOutNode },
  { name: "stopAndError", schema: stopAndErrorYaml, node: stopAndErrorNode },
  { name: "switch", schema: switchYaml, node: switchNode },
  { name: "wait", schema: waitYaml, node: waitNode },
  { name: "webhook", schema: webhookYaml, node: webhookNode },
];
