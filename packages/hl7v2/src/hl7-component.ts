import type {
  HL7DataTypeDefinition,
  HL7FieldDefinition,
} from 'hl7v2-dictionary';
import { toHL7DateTime } from 'hl7v2-dictionary';
import { HL7Error } from './hl7-error.js';
import type { HL7Field } from './hl7-field.js';
import type { HL7Message } from './hl7-message.js';
import type { HL7Repetition } from './hl7-repetition.js';
import type { HL7Segment } from './hl7-segment.js';
import {
  Hl7SubComponent,
  type Hl7SubComponentParseOptions,
  type Hl7SubComponentSerializeOptions,
} from './hl7-sub-component.js';
import { hl7Escape, hl7UnEscape } from './utils/hl7-escape.js';
import { numberToText } from './utils/number-to-text.js';
import { toDate } from './utils/to-date.js';

/**
 * A component of a field repetition. A component of a primitive data type
 * holds one value; a component of a composite data type holds sub-components.
 * For a field of a primitive type, the field's single value is its
 * component 1.
 */
export class Hl7Component {
  /** The sub-components of a composite component; `undefined` for a primitive one. */
  declare protected _subComponents?: Hl7SubComponent[];
  /** The value of a primitive component, as sub-component 1; `undefined` for a composite one. */
  declare protected _data?: Hl7SubComponent;
  /**
   * Sub-components a primitive component received beyond its first, kept as
   * received (HL7-encoded) so the message serializes back unchanged
   */
  protected _extra?: string[];
  /** The component's definition; `definition` returns it. */
  declare protected _definition: HL7FieldDefinition;
  /** The definition of the component's data type; `typeDef` returns it. */
  declare protected _typeDef: HL7DataTypeDefinition;
  /** The repetition the component belongs to. */
  readonly repetition: HL7Repetition;
  /** The component's position, from 1. */
  readonly position: number;

  /**
   * Creates an empty component. Components are normally created by
   * `HL7Repetition.component()`.
   *
   * @param repetition - The repetition the component belongs to.
   * @param position - The component's position, from 1.
   * @param def - The component's definition.
   * @throws `Error` when the dictionary has no data type `def.type`.
   */
  constructor(
    repetition: HL7Repetition,
    position: number,
    def: HL7FieldDefinition,
  ) {
    this.repetition = repetition;
    this.position = position;
    this._definition = def;
    this._typeDef = this.message.dictionary.types[this._definition.type];
    if (!this._typeDef)
      throw new Error(`Unknown data type: ${this._definition.type}`);
    if (this.isPrimitive) {
      this._data = new Hl7SubComponent(this, 1, this.definition);
    }
    this.clear();
  }

  /** The field's message. */
  get message(): HL7Message {
    return this.field.message;
  }

  /** The field's segment. */
  get segment(): HL7Segment {
    return this.field.segment;
  }

  /** The repetition's field. */
  get field(): HL7Field {
    return this.repetition.field;
  }

  /** The component's definition, from the field's data type. */
  get definition(): HL7FieldDefinition {
    return this._definition;
  }

  /** The definition of the component's data type. */
  get typeDef(): HL7DataTypeDefinition {
    return this._typeDef;
  }

  /** Whether the component's data type has no components. */
  get isPrimitive(): boolean {
    return !this.typeDef.fields;
  }

  /** The sub-components created so far; `undefined` for a primitive component. */
  get subComponents(): Hl7SubComponent[] | undefined {
    return this._subComponents;
  }

  /**
   * Removes the component's value (and any further sub-components of a
   * primitive component) or its sub-components.
   */
  clear() {
    this._extra = undefined;
    /* A primitive component - of a primitive field or of a composite one */
    if (this._data) this._data.value = undefined;
    else this._subComponents = [];
  }

  /** Whether the component has no value. */
  isEmpty(): boolean {
    if (this._data) return this._data.isEmpty();
    if (this._subComponents) {
      for (const sub of this._subComponents) {
        if (!sub.isEmpty()) return false;
      }
    }
    return true;
  }

  /**
   * Returns the sub-component at a position. For a composite component it is
   * created when needed. A primitive component (of a primitive field or of a
   * composite one) holds its value as sub-component 1: `subcomp(1)` returns
   * it. Read and write its further sub-components with `getValue(n)` and
   * `setValue(value, n)`.
   *
   * @param position - The sub-component position, from 1.
   * @returns The sub-component.
   * @throws `Error` for a position below 1, and for any position but 1 of a
   *   primitive component.
   */
  subcomp(position: number): Hl7SubComponent {
    /* A primitive component's further sub-components: getValue/setValue(v, n) */
    if (this._data) {
      if (position === 1) return this._data;
      throw new Error(
        'A primitive component has no sub-components; read and write further ones with getValue(n) and setValue(value, n)',
      );
    }
    if (position < 1) throw new Error('Invalid sub-component position');
    let subComponent = this._subComponents![position - 1];
    if (!subComponent) {
      let fDef = this.typeDef.fields?.[String(position)];
      if (!fDef) {
        if (position === 1) fDef = this.definition;
        else
          fDef = {
            type: 'ST',
          };
      }
      subComponent = new Hl7SubComponent(this, position, fDef);
      this._subComponents![position - 1] = subComponent;
    }
    return subComponent;
  }

  /**
   * Returns the value as a `Date`, for a DT, DTM or TS value (see
   * `parseHL7DateTime()`): read in its offset, or as local time without one.
   *
   * @param subComponent - The sub-component position, from 1. Default 1.
   * @returns The date, or `undefined` when the value is empty.
   * @throws `TypeError` for a value that is not a valid HL7 date/time.
   */
  getDate(subComponent?: number): Date | undefined {
    return toDate(this.getValue(subComponent));
  }

  /**
   * Returns the value of the component, or of a sub-component. For a
   * primitive component, sub-component 1 is the value itself; a further
   * sub-component is one received after it, returned unescaped.
   *
   * @param subComponent - The sub-component position, from 1. Default 1.
   * @returns The value, or `undefined` when there is none.
   */
  getValue(subComponent?: number): any | undefined {
    if (this._data) {
      if (!subComponent || subComponent <= 1) return this._data.value;
      const extra = this._extra?.[subComponent - 2];
      return extra ? hl7UnEscape(extra, this.field.message) : undefined;
    }
    return this._subComponents![(subComponent ?? 1) - 1]?.value;
  }

  /**
   * Sets the value of the component, or of a sub-component. For a primitive
   * component, setting sub-component 1 drops any further sub-components it
   * has.
   *
   * @param value - The value.
   * @param subComponent - The sub-component position, from 1. Default 1.
   * @returns The component, for chaining.
   *
   * @example
   * ```ts
   * pid.field(PIDSegment.PatientName).comp(1).setValue('DOE', 1); // XPN.1 FN.1 surname
   * ```
   */
  setValue(value: any, subComponent?: number): this {
    if (this._data && (!subComponent || subComponent === 1)) {
      this._extra = undefined;
      this._data.value = value;
      return this;
    }
    if (this._data) {
      /* A primitive component holds further sub-components HL7-encoded */
      const extra = (this._extra = this._extra || []);
      while (extra.length < subComponent! - 1) extra.push('');
      extra[subComponent! - 2] =
        value == null
          ? ''
          : hl7Escape(
              typeof value === 'number' ? numberToText(value) : String(value),
              this.field.message,
            );
      return this;
    }
    this.subcomp(subComponent || 1).value = value;
    return this;
  }

  /**
   * Replaces the component's content with HL7 text, unescaped and decoded by
   * its data type. Without `options.strict`, a value the type cannot read is
   * kept as text.
   *
   * @param value - The component as HL7 text.
   * @param options - Parse options.
   * @throws `HL7Error` with code 102 and the location (segment, sequence,
   *   field, component, repetition), with `options.strict`, for a value its
   *   data type cannot read.
   */
  fromHL7String(value: string, options?: Hl7ComponentParseOptions) {
    this._extra = undefined;
    if (value === '') {
      this.setValue(undefined);
      return;
    }
    if (this._data) {
      const { subComponentSeparator } = this.field.message;
      const k = value.indexOf(subComponentSeparator);
      if (k >= 0) {
        this._extra = value.substring(k + 1).split(subComponentSeparator);
        value = value.substring(0, k);
      }
      const decode = this.definition.decode || this.typeDef.decode;
      const unescaped = hl7UnEscape(value, this.field.message);
      try {
        if (Buffer.isBuffer(unescaped) || unescaped == null)
          (this._data as any)._value = unescaped;
        else
          (this._data as any)._value = decode
            ? decode(unescaped, true)
            : unescaped;
      } catch (e: any) {
        if (!options?.strict) {
          (this._data as any)._value = unescaped;
          return;
        }
        const location = `${this.segment.segmentType}.${this.field.position}.${this.position}[${this.repetition.index}]`;
        const err = new HL7Error(
          `The field (${location}) contained data of the wrong data type. ${e.message}.`,
          {
            segmentType: this.segment.segmentType,
            segmentSequence: this.segment.sequence,
            fieldPosition: this.field.position,
            componentPosition: this.position,
            repetitionIndex: this.repetition.index,
            hl7ErrorCode: 102,
          },
        );
        err.stack = e.stack;
        throw err;
      }
      return;
    } else {
      this._subComponents = [];
      const subComponents = value.split(
        this.field.message.subComponentSeparator,
      );
      let pos = 1;
      for (const subComponent of subComponents) {
        this.subcomp(pos++)!.fromHL7String(subComponent, options);
      }
    }
  }

  /**
   * Serializes the component: the value encoded by its data type and escaped,
   * or the sub-components joined with the sub-component separator. `null` is
   * written as `""`.
   *
   * @param options - Hooks that replace the text of a part.
   * @returns The component as HL7 text. When `options.serializeComponent` is
   *   given, its result.
   */
  toHL7String(options?: Hl7ComponentSerializeOptions) {
    let str: any;
    if (this._data) {
      let v = this._data.value;
      if (v === null && !this._extra) return '""';
      if (v === undefined && !this._extra) return '';
      const encode = this.definition.encode || this.typeDef.encode;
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
      str = v == null ? '' : hl7Escape(v, this.field.message);
      if (this._extra) {
        const { subComponentSeparator } = this.segment.message;
        str = [str, ...this._extra].join(subComponentSeparator);
        while (str.endsWith(subComponentSeparator))
          str = str.substring(0, str.length - 1);
      }
    } else {
      const { subComponentSeparator } = this.segment.message;
      str = this._subComponents!.map(subComponent =>
        subComponent.toHL7String(options),
      ).join(subComponentSeparator);
      while (str.endsWith(subComponentSeparator))
        str = str.substring(0, str.length - 1);
    }
    if (options?.serializeComponent)
      return String(options?.serializeComponent(this, str, options) || '');
    return str;
  }

  /** Returns the component as HL7 text (see `toHL7String()`). */
  [Symbol.toStringTag]() {
    return this.toHL7String();
  }
}

/** Options of `Hl7Component.fromHL7String()`. */
export interface Hl7ComponentParseOptions extends Hl7SubComponentParseOptions {}

/** Options of `Hl7Component.toHL7String()`. */
export interface Hl7ComponentSerializeOptions extends Hl7SubComponentSerializeOptions {
  /**
   * Replaces a component's text. Called with the component and the text it
   * serializes to; returns the text to write.
   */
  serializeComponent?: (
    component: Hl7Component,
    serializedString: string,
    options?: Hl7ComponentSerializeOptions,
  ) => string;
}
