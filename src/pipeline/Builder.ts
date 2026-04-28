// ─────────────────────────────────────────────────────────────────────────────
// FLUENT PIPELINE BUILDER
//
// Provides a fluent API for constructing Pipeline definitions.
//
// Usage:
//   const myPipeline = pipeline("my-pipeline")
//     .step("prompt.input",     promptZeroNode, "promptZero.done")
//     .step("promptZero.done",  generateNode,   "generate.done")
//     .step("generate.done",    imageReaderNode,"imageReader.done")
//     .step("imageReader.done", promptWriterNode,"promptWriter.done")
//     .config({ maxRetries: 3 })
//     .build((id, topic) => ({ id, cycle: 0 }));
//
// Multi-topic nodes (declared via node.inputTopics) automatically subscribe
// to all their topics — no need for duplicate steps.
// ─────────────────────────────────────────────────────────────────────────────

import type {
  Node,
  Pipeline,
  PipelineConfig,
  SeedFn,
  Topic,
} from "../types/index.js";

/**
 * Fluent builder for Pipeline definitions.
 */
export class PipelineBuilder {
  private steps: {
    inputTopic: Topic;
    node: Node;
    outputTopic: Topic;
  }[] = [];
  private name: string;
  private _config: PipelineConfig = {};

  constructor(name: string) {
    this.name = name;
  }

  /**
   * Add a step to the pipeline.
   * @param inputTopic - Topic this step reads from.
   * @param node - The node instance.
   * @param outputTopic - Topic this step writes to.
   */
  step(
    inputTopic: Topic,
    node: Node,
    outputTopic: Topic,
  ): this {
    this.steps.push({ inputTopic, node, outputTopic });
    return this;
  }

  /**
   * Set pipeline-level configuration.
   */
  withConfig(
    cfg: PipelineConfig,
  ): this {
    this._config = { ...this._config, ...cfg };
    return this;
  }

  /**
   * Build the Pipeline definition.
   * @param seedFn - Function to create initial store records.
   */
  build(seedFn: SeedFn): Pipeline {
    return {
      name: this.name,
      steps: this.steps.map((s) => ({
        node: s.node,
        inputTopic: s.inputTopic,
        outputTopic: s.outputTopic,
      })),
      startTopic: this.steps[0]?.inputTopic ?? "",
      seedFn,
      config: Object.keys(this._config).length > 0 ? this._config : undefined,
    };
  }
}

/**
 * Create a new fluent pipeline builder.
 * @param name - Human-readable pipeline name.
 */
export function pipeline(name: string): PipelineBuilder {
  return new PipelineBuilder(name);
}
