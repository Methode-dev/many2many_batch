/** @odoo-module **/

import { Component } from "@odoo/owl";
import { Field } from "@web/views/fields/field";
import { Domain } from "@web/core/domain";
import { evaluateBooleanExpr } from "@web/core/py_js/py";
import { useRecordObserver } from "@web/model/relational_model/utils";

/**
 * Thin wrapper around Odoo's <Field> for a group-by cell in the batch table.
 *
 * Propagation of value changes to all records in the same group is handled
 * by BatchRenderer, which wraps group.records[0].update() and awaits each
 * sibling update in sequence.  This component has no propagation logic.
 *
 * Domain forwarding
 * ─────────────────
 * In Odoo 19 the view compiler bakes domain expressions directly into compiled
 * template code; they are NOT stored in activeFields.  GroupByCell bypasses
 * the compiler, so activeFields[name].domain is always undefined here.
 *
 * Instead we use the pre-computed "allowed_<field>_ids" Many2many pattern:
 * if the comodel record exposes e.g. allowed_visa_situation_ids in its
 * evalContext, we build [['id', 'in', <ids>]] and pass it to <Field>.
 *
 * Only applied to many2one fields — other widgets (e.g. IntegerField) do not
 * accept domain in their static props and OWL would throw an unknown-key error.
 */
export class GroupByCell extends Component {
    static template = "many2many_batch.GroupByCell";
    static components = { Field };

    static props = {
        record: { type: Object },
        name: { type: String },
        readonly: { type: Boolean, optional: true },
        // The sub-list's column for this field, when the consumer declared one.
        fieldNode: { type: Object, optional: true },
        // Called with the record when THIS cell's value changes (never on the
        // initial render). The table dialog uses it to write the row through
        // immediately; batch-table cells leave it unset.
        onChanged: { type: Function, optional: true },
    };

    setup() {
        if (!this.props.onChanged) {
            return;
        }
        // useRecordObserver subscribes to whatever its callback reads, so reading
        // our own field is what narrows this to "this cell changed" instead of
        // "anything on the row changed". It also fires once on mount, which is
        // not an edit.
        let initial = true;
        useRecordObserver((record) => {
            void record.data[this.props.name];
            if (initial) {
                initial = false;
                return;
            }
            this.props.onChanged(record);
        });
    }

    /**
     * The subset of many2one props that come from `options="{...}"` on the field,
     * mapped the same way extractM2OFieldProps does (web/.../many2one_field.js).
     * Only the keys actually set are returned, so the widget keeps its defaults
     * for the rest.
     */
    many2oneOptionProps(record, name) {
        // Odoo 19 keeps a column's options on its arch node, not in activeFields.
        const options = this.props.fieldNode?.options || record.activeFields?.[name]?.options || {};
        const props = {};
        if (options.no_open) {
            props.canOpen = false;
        }
        if (options.no_create) {
            props.canCreate = false;
            props.canCreateEdit = false;
            props.canQuickCreate = false;
        }
        if (options.no_create_edit) {
            props.canCreateEdit = false;
        }
        if (options.no_quick_create) {
            props.canQuickCreate = false;
        }
        return props;
    }

    /**
     * Whether the field itself refuses to be written, as opposed to the host
     * asking for a read-only cell.
     *
     * <Field> only applies a field's own readonly when it is handed a fieldInfo,
     * which this component does not do — so without this, a computed field with no
     * inverse (a crew line's full name, built from the contact's name parts)
     * rendered as an editable input whose value had nowhere to go. Mirrors what
     * Field does with a fieldInfo: evaluate the arch modifier, which
     * Field.parseFieldNode already seeds from the model's own readonly flag; the
     * descriptor is the fallback when a column has no arch entry at all.
     */
    fieldIsReadonly(record, name) {
        const modifier = record.activeFields?.[name]?.readonly;
        if (modifier !== undefined && modifier !== null) {
            return evaluateBooleanExpr(modifier, record.evalContextWithVirtualIds);
        }
        return Boolean(record.fields?.[name]?.readonly);
    }

    get fieldProps() {
        const record = this.props.record;
        const name = this.props.name;
        const base = {
            record,
            name,
            readonly: Boolean(this.props.readonly) || this.fieldIsReadonly(record, name),
        };

        // A column that names a widget (e.g. widget="many2one_country_flag")
        // renders through it, with the column's own options and context.
        if (this.props.fieldNode?.widget) {
            return { ...base, fieldInfo: this.props.fieldNode };
        }

        const fieldType = record.fields?.[name]?.type;
        // Always numeric: "21/10/2026", the year always printed, rather than
        // Odoo's condensed "Oct 21" for a date in the current year. These
        // tables are for typing in and checking identity documents, where a
        // date without its year is not a date. Not read off the column's
        // `options`: Odoo 19 keeps a field's options on its fieldInfo, not in
        // activeFields, and this component renders <Field> without one — so
        // the `numeric` the views set never arrived here.
        if (fieldType === "date" || fieldType === "datetime") {
            base.numeric = true;
            return base;
        }
        if (fieldType !== "many2one") {
            return base;
        }
        // Apply the sub-view's own many2one options. This component renders <Field>
        // without a fieldInfo, so extractM2OFieldProps never runs and the widget
        // falls back to its permissive defaults (canOpen / canCreateEdit /
        // canQuickCreate all true) — meaning options like no_open, set on the list
        // column, were silently ignored here while being honoured everywhere else.
        Object.assign(base, this.many2oneOptionProps(record, name));

        // Primary path: domain stored in activeFields (Odoo <19 / future versions).
        const domainExpr = record.activeFields?.[name]?.domain;
        if (domainExpr) {
            try {
                return { ...base, domain: new Domain(domainExpr).toList(record.evalContext) };
            } catch (e) {
                console.warn(`[GroupByCell:${name}] domain eval failed:`, e, domainExpr);
            }
        }

        // Fallback: allowed_<field_base>_ids in evalContext.
        // visa_situation_id → allowed_visa_situation_ids
        const allowedKey = `allowed_${name.replace(/_id$/, "")}_ids`;
        const allowedIds = record.evalContext?.[allowedKey];
        if (allowedIds !== undefined && allowedIds !== false) {
            try {
                return { ...base, domain: [["id", "in", [...allowedIds]]] };
            } catch (e) {
                console.warn(`[GroupByCell:${name}] allowed-ids fallback failed:`, e);
            }
        }

        return base;
    }

}
