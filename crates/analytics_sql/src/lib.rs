//! Rewrites a deployment's analytics SQL to run on its physical tables,
//! rejecting anything that reaches past them. Checks are on the syntax tree.

use std::{
    collections::BTreeMap,
    ops::ControlFlow,
};

use anyhow::Result;
use errors::ErrorMetadata;
use serde_json::Value as JsonValue;
use sqlparser::{
    ast::{
        Ident,
        ObjectName,
        ObjectNamePart,
        Query,
        Select,
        SetExpr,
        Statement,
        TableAlias,
        TableFactor,
        Value,
        ValueWithSpan,
        VisitMut,
        VisitorMut,
    },
    dialect::GenericDialect,
    parser::Parser,
};

const MAX_SQL_BYTES: usize = 64 << 10;

/// A Convex table's location in the engine.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PhysicalTable {
    pub database: String,
    pub table: String,
}

/// Keyed by (component path, table name); the root path is empty.
pub type Tables = BTreeMap<(String, String), PhysicalTable>;

/// Values for `:name` placeholders.
pub type Parameters = BTreeMap<String, JsonValue>;

/// Returns `sql` as one `SELECT` over physical tables with parameters
/// inlined. Tables are written `orders` or `"component/path".orders`.
pub fn rewrite(sql: &str, parameters: &Parameters, tables: &Tables) -> Result<String> {
    if sql.len() > MAX_SQL_BYTES {
        return Err(invalid("The query is too long"));
    }
    let mut statements = Parser::parse_sql(&GenericDialect {}, sql)
        .map_err(|error| invalid(format!("The query does not parse: {error}")))?;
    let [statement] = statements.as_mut_slice() else {
        return Err(invalid("Send exactly one statement"));
    };
    if !matches!(statement, Statement::Query(_)) {
        return Err(invalid("Only SELECT queries are supported"));
    }
    let mut rewriter = Rewriter {
        parameters,
        tables,
        with: Vec::new(),
    };
    match statement.visit(&mut rewriter) {
        ControlFlow::Break(message) => Err(invalid(message)),
        ControlFlow::Continue(()) => Ok(statement.to_string()),
    }
}

fn invalid(message: impl Into<String>) -> anyhow::Error {
    ErrorMetadata::bad_request("InvalidAnalyticsQuery", message.into()).into()
}

/// A query's `WITH` names, lowercased and in order. A name is visible only
/// after its own definition, or inside it when the clause is recursive.
struct With {
    names: Vec<String>,
    visible: usize,
}

struct Rewriter<'a> {
    parameters: &'a Parameters,
    tables: &'a Tables,
    /// The `WITH` clause of each enclosing query. Its names are not
    /// rewritten.
    with: Vec<With>,
}

impl Rewriter<'_> {
    fn physical(&self, name: &ObjectName) -> Result<&PhysicalTable, String> {
        let parts: Option<Vec<&Ident>> = name.0.iter().map(ObjectNamePart::as_ident).collect();
        let (component, table) = match parts.as_deref() {
            Some([table]) => (None, *table),
            Some([component, table]) => (Some(*component), *table),
            _ => return Err(format!("{name} is not a table of this deployment")),
        };
        let matches = |ident: &Ident, name: &str| match ident.quote_style {
            Some(_) => ident.value == name,
            None => ident.value.eq_ignore_ascii_case(name),
        };
        let mut found = self.tables.iter().filter(|((path, name), _)| {
            matches(table, name) && component.map_or(path.is_empty(), |c| matches(c, path))
        });
        match (found.next(), found.next()) {
            (Some((_, physical)), None) => Ok(physical),
            (Some(_), Some(_)) => Err(format!("{name} matches several tables; quote its name")),
            (None, _) => Err(format!(
                "{name} is not an analytics table of this deployment"
            )),
        }
    }
}

impl VisitorMut for Rewriter<'_> {
    type Break = String;

    fn pre_visit_statement(&mut self, statement: &mut Statement) -> ControlFlow<String> {
        // E.g. `WITH x AS (DELETE ..)`.
        match statement {
            Statement::Query(_) => ControlFlow::Continue(()),
            _ => ControlFlow::Break("Only SELECT queries are supported".to_owned()),
        }
    }

    fn pre_visit_query(&mut self, query: &mut Query) -> ControlFlow<String> {
        fn selects_only(body: &SetExpr) -> bool {
            match body {
                SetExpr::Select(_) | SetExpr::Query(_) | SetExpr::Values(_) => true,
                SetExpr::SetOperation { left, right, .. } => {
                    selects_only(left) && selects_only(right)
                },
                // `TABLE x` names a table outside a FROM clause.
                _ => false,
            }
        }
        if !selects_only(&query.body)
            || !query.locks.is_empty()
            || query.for_clause.is_some()
            || query.settings.is_some()
            || query.format_clause.is_some()
            || !query.pipe_operators.is_empty()
        {
            return ControlFlow::Break("Only plain SELECT queries are supported".to_owned());
        }
        let ctes = query.with.iter().flat_map(|with| &with.cte_tables);
        self.with.push(With {
            names: ctes
                .map(|cte| cte.alias.name.value.to_lowercase())
                .collect(),
            visible: query.with.as_ref().is_some_and(|with| with.recursive) as usize,
        });
        ControlFlow::Continue(())
    }

    fn post_visit_query(&mut self, _: &mut Query) -> ControlFlow<String> {
        self.with.pop();
        // A query's definitions are its first child queries, in order.
        if let Some(parent) = self.with.last_mut() {
            parent.visible = (parent.visible + 1).min(parent.names.len());
        }
        ControlFlow::Continue(())
    }

    fn pre_visit_select(&mut self, select: &mut Select) -> ControlFlow<String> {
        match select.into {
            Some(_) => ControlFlow::Break("SELECT INTO is not supported".to_owned()),
            None => ControlFlow::Continue(()),
        }
    }

    fn pre_visit_table_factor(&mut self, factor: &mut TableFactor) -> ControlFlow<String> {
        let TableFactor::Table {
            name,
            alias,
            args,
            with_hints,
            version,
            partitions,
            json_path,
            sample,
            index_directives,
            ..
        } = factor
        else {
            return match factor {
                TableFactor::Derived { .. }
                | TableFactor::NestedJoin { .. }
                | TableFactor::UNNEST { .. } => ControlFlow::Continue(()),
                _ => ControlFlow::Break("Table functions are not supported".to_owned()),
            };
        };
        if args.is_some()
            || !with_hints.is_empty()
            || version.is_some()
            || !partitions.is_empty()
            || json_path.is_some()
            || sample.is_some()
            || !index_directives.is_empty()
        {
            return ControlFlow::Break(format!("Unsupported options on table {name}"));
        }
        let written = match name.0.as_slice() {
            [ObjectNamePart::Identifier(only)]
                if self.with.iter().any(|with| {
                    with.names[..with.visible].contains(&only.value.to_lowercase())
                }) =>
            {
                return ControlFlow::Continue(());
            },
            [.., ObjectNamePart::Identifier(last)] => last.clone(),
            _ => return ControlFlow::Break(format!("{name} is not a table of this deployment")),
        };
        let physical = match self.physical(name) {
            Ok(physical) => physical,
            Err(message) => return ControlFlow::Break(message),
        };
        *name = ObjectName::from(vec![
            Ident::with_quote('"', &physical.database),
            Ident::with_quote('"', &physical.table),
        ]);
        alias.get_or_insert(TableAlias {
            explicit: true,
            name: written,
            columns: vec![],
            at: None,
        });
        ControlFlow::Continue(())
    }

    fn pre_visit_ident(&mut self, ident: &mut Ident) -> ControlFlow<String> {
        // Hidden engine columns such as `"$path"`.
        match ident.value.starts_with('$') {
            true => ControlFlow::Break(format!("Column {ident} is not available")),
            false => ControlFlow::Continue(()),
        }
    }

    fn pre_visit_value(&mut self, value: &mut ValueWithSpan) -> ControlFlow<String> {
        let Value::Placeholder(placeholder) = &value.value else {
            return ControlFlow::Continue(());
        };
        let Some(name) = placeholder.strip_prefix(':') else {
            return ControlFlow::Break(format!("Write parameters as :name, not {placeholder}"));
        };
        value.value = match self.parameters.get(name) {
            Some(JsonValue::String(text)) => Value::SingleQuotedString(text.clone()),
            Some(JsonValue::Number(number)) => Value::Number(number.to_string(), false),
            Some(JsonValue::Bool(boolean)) => Value::Boolean(*boolean),
            Some(JsonValue::Null) => Value::Null,
            Some(_) => return ControlFlow::Break(format!("Parameter {name} is not a scalar")),
            None => return ControlFlow::Break(format!("No value for parameter {name}")),
        };
        ControlFlow::Continue(())
    }
}
