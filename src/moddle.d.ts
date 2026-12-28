/** Minimal declarations for the bpmn-moddle APIs used by this project. */
declare module 'bpmn-moddle' {
  interface TypeDescriptor {
    propertiesByName: Record<string, { isReference?: boolean } | undefined>
    allTypes: { name: string }[]
  }

  interface ParseResult {
    warnings: { message: string }[]
    elementsById: Record<string, { $type: string }>
  }

  export class BpmnModdle {
    getType(name: string): { $descriptor: TypeDescriptor }
    fromXML(xml: string, opts?: { lax: boolean }): Promise<ParseResult>
  }
}
