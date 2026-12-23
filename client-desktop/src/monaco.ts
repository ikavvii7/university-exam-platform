import { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import editorWorker from "monaco-editor/editor/editor.worker?worker";

const globalScope = self as unknown as {
  MonacoEnvironment?: {
    getWorker: (_workerId: string, _label: string) => Worker;
  };
};

globalScope.MonacoEnvironment = {
  getWorker: () => new editorWorker(),
};

loader.config({ monaco });
