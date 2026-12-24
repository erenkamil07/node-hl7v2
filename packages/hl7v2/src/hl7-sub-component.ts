import type {
  HL7DataTypeDefinition,
  HL7FieldDefinition,
} from 'hl7v2-dictionary';
import { toHL7DateTime } from 'hl7v2-dictionary';
import type { Hl7Component } from './hl7-component.js';
import { HL7Error } from './hl7-error.js';
import type { HL7Field } from './hl7-field.js';
import type { HL7Message } from './hl7-message.js';
import type { HL7Segment } from './hl7-segment.js';
import { hl7Escape, hl7UnEscape } from './utils/hl7-escape.js';
import { numberToText } from './utils/number-to-text.js';

/**
 * A sub-component of a composite component: the smallest unit of a message.
 * A primitive component also keeps its value in one, as sub-component 1.
 */
export class Hl7SubComponent {
  /** The sub-component's definition; `definition` returns it. */
  declare protected _definition: HL7FieldDefinition;
  /** The definition of its data type; `typeDef` returns it. */
  declare protected _typeDef: HL7DataTypeDefinition;
  /** The component the sub-component belongs to. */
  readonly component: Hl7Component;
  /** The sub-component's position, from 1. */
  readonly position: number;
  /** The value, as `value` returns it. Set without decoding. */
  protected _value?: any;

  /**
   * Creates an empty sub-component. Sub-components are normally created by
   * `Hl7Component.subcomp()`.
   *
   * @param component - The component the sub-component belongs to.
   * @param position - The sub-component's position, from 1.
   * @param def - The sub-component's definition.
   * @throws `Error` when the dictionary has no data type `def.type`.
   */
  constructor(
    component: Hl7Component,
    position: number,
    def: HL7FieldDefinition,
  ) {
    this.component = component;
    this.position = position;
    this._definition = def;
    this._typeDef = this.field.message.dictionary.types[this._definition.type];
    if (!this._typeDef)
      /* c8 ignore next */
      throw new Error(`Unknown data type: ${this._definition.type}`);
  }

  /** The field's message. */
  get message(): HL7Message {
    return this.field.message;
  }

  /** The field's segment. */
  get segment(): HL7Segment {
    return this.field.segment;
  }

  /** The component's field. */
  get field(): HL7Field {
    return this.component.field;
  }

  /** The sub-component's definition. */
  get definition(): HL7FieldDefinition {
    return this._definition;
  }

  /** The definition of its data type. */
  get typeDef(): HL7DataTypeDefinition {
    return this._typeDef;
  }

  /**
   * The value. Setting it decodes it by the data type, unless it is `null` or
   * `undefined`; `null` is HL7's null.
   */
  get value(): any | undefined {
    return this._value;
  }

  /**
   * Sets the value, decoded by the data type unless it is `null` or
   * `undefined`. `null` is HL7's null.
   */
  set value(value: any) {
    const decode = this.definition.decode || this.typeDef.decode;
    this._value = decode && value != null ? decode(value) : value;
  }

  /** Whether there is no value: none set, or an empty string. */
  isEmpty(): boolean {
    return this._value == null || this._value === '';
  }

  /**
   * Replaces the value with HL7 text, unescaped and decoded by the data type.
   * Without `options.strict`, a value the type cannot read is kept as text.
   *
   * @param value - The sub-component as HL7 text.
   * @param options - Parse options.
   * @throws `HL7Error` with code 102 and its location, with `options.strict`,
   *   for a value its data type cannot read.
   */
  fromHL7String(value: string, options?: Hl7SubComponentParseOptions) {
    this._value = undefined;
    if (!value) return;
    const unescaped = hl7UnEscape(value, this.field.message);
    try {
      if (Buffer.isBuffer(unescaped) || unescaped == null)
        this.value = unescaped;
      else {
        const decode = this.definition.decode || this.typeDef.decode;
        /* Read from HL7 text: HL7's own format only */
        this._value = decode ? decode(unescaped, true) : unescaped;
      }
    } catch (e: any) {
      if (!options?.strict) {
        this._value = unescaped;
        return;
      }
      const location = `${this.segment.segmentType}.${this.field.position}.${this.component.position}.${this.position}[${this.component.repetition.index}]`;
      throw new HL7Error(
        `The field (${location}) contained data of the wrong data type. ${e.message}.`,
        {
          segmentType: this.segment.segmentType,
          segmentSequence: this.segment.sequence,
          fieldPosition: this.field.position,
          componentPosition: this.component.position,
          subComponentPosition: this.position,
          repetitionIndex: this.component.repetition.index,
          hl7ErrorCode: 102,
        },
      );
    }
  }

  /**
   * Serializes the value, encoded by its data type and escaped; `null` as
   * `""`.
   *
   * @param options - Hooks that replace the text of a part.
   * @returns The sub-component as HL7 text. When
   *   `options.serializeSubComponent` is given, its result.
   */
  toHL7String(options?: Hl7SubComponentSerializeOptions) {
    const encode = this.definition.encode || this.typeDef.encode;
    let v = this.value;
    if (v === null) return '""';
    if (v === undefined) return '';
    if (encode) {
      try {
        v = encode(v);
      } catch {
        v = v == null ? v : String(v);
      }
    } else {
      if (typeof v === 'object' && v instanceof Date) v = toHL7DateTime(v);
      else if (typeof v === 'number') v = numberToText(v);
    }
    const str = hl7Escape(v, this.field.message);
    if (options?.serializeSubComponent)
      return String(options?.serializeSubComponent(this, str, options) || '');
    return str;
  }

  /** Returns the sub-component as HL7 text (see `toHL7String()`). */
  [Symbol.toStringTag]() {
    return this.toHL7String();
  }
}

/** Options of `fromHL7String()` at every level. */
export interface Hl7SubComponentParseOptions {
  /**
   * Throw an `HL7Error` with code 102 for a value its data type cannot read,
   * instead of keeping it as text. Default `false`.
   */
  strict?: boolean;
}

/** Options of `Hl7SubComponent.toHL7String()`. */
export interface Hl7SubComponentSerializeOptions {
  /**
   * Replaces a sub-component's text. Called for sub-components of composite
   * components, with the sub-component and the text it serializes to; returns
   * the text to write.
   */
  serializeSubComponent?: (
    subComponent: Hl7SubComponent,
    serializedString: string,
    options?: Hl7SubComponentSerializeOptions,
  ) => string;
}
