use std::ops::Range;

use cssparser::{ParseError, Parser, Token, serialize_string};

use super::ResourceKind;

#[cfg(test)]
mod tests;

/// Resolves the resource URLs in a stylesheet or style attribute, preserving the surrounding CSS.
pub(super) fn rewrite(
    input: &str,
    resolve: impl FnMut(ResourceKind, &str) -> Option<String>,
) -> String {
    let mut rewriter = Rewriter {
        input,
        output: String::with_capacity(input.len()),
        copied: 0,
        resolve,
    };
    // cssparser bounds recursive block parsing. Omit over-nested CSS instead of copying
    // declarations that could not be inspected.
    if rewriter
        .walk(
            &mut Parser::new(input),
            Contents::Rules(ResourceKind::Image),
        )
        .is_err()
    {
        return String::new();
    }
    rewriter.output.push_str(&input[rewriter.copied..]);
    escape_style_end_tags(rewriter.output)
}

#[derive(Clone, Copy)]
enum Contents {
    Rules(ResourceKind),
    Values(ResourceKind),
    StringSources(ResourceKind),
}

impl Contents {
    fn kind(self) -> ResourceKind {
        match self {
            Self::Rules(kind) | Self::Values(kind) | Self::StringSources(kind) => kind,
        }
    }

    fn function(name: &str, kind: ResourceKind) -> Self {
        if ["url", "src", "image-set", "-webkit-image-set", "image"]
            .iter()
            .any(|source| name.eq_ignore_ascii_case(source))
        {
            Self::StringSources(kind)
        } else {
            Self::Values(kind)
        }
    }
}

enum Statement {
    Start,
    Body,
    ImportSource,
    FontFacePrelude,
    OtherPrelude,
}

struct Rewriter<'a, F> {
    input: &'a str,
    output: String,
    copied: usize,
    resolve: F,
}

impl<F: FnMut(ResourceKind, &str) -> Option<String>> Rewriter<'_, F> {
    fn walk(&mut self, parser: &mut Parser<'_>, contents: Contents) -> Result<(), ParseError<()>> {
        let rules = matches!(contents, Contents::Rules(_));
        let mut statement = Statement::Start;
        loop {
            let start = parser.position().byte_index();
            let Ok(token) = parser.next_including_whitespace_and_comments().cloned() else {
                return Ok(());
            };
            let kind = match statement {
                Statement::Start | Statement::Body => Some(contents.kind()),
                Statement::ImportSource => Some(ResourceKind::Stylesheet),
                Statement::FontFacePrelude | Statement::OtherPrelude => None,
            };
            let string_is_url = matches!(statement, Statement::ImportSource)
                || matches!(contents, Contents::StringSources(_));

            match token {
                Token::WhiteSpace(_) | Token::Comment(_) | Token::CDO | Token::CDC => continue,
                Token::AtKeyword(name) if rules && matches!(statement, Statement::Start) => {
                    statement = if name.eq_ignore_ascii_case("import") {
                        Statement::ImportSource
                    } else if name.eq_ignore_ascii_case("font-face") {
                        Statement::FontFacePrelude
                    } else {
                        Statement::OtherPrelude
                    };
                    continue;
                }
                Token::Semicolon if rules => {
                    statement = Statement::Start;
                    continue;
                }
                Token::UnquotedUrl(url) if let Some(kind) = kind => {
                    self.replace(start..parser.position().byte_index(), kind, &url, true);
                }
                Token::QuotedString(url)
                    if let Some(kind) = kind
                        && string_is_url =>
                {
                    self.replace(start..parser.position().byte_index(), kind, &url, false);
                }
                Token::Function(name) => {
                    let nested = kind.map(|kind| Contents::function(&name, kind));
                    self.walk_nested(parser, nested)?;
                }
                Token::ParenthesisBlock | Token::SquareBracketBlock => {
                    self.walk_nested(parser, kind.map(Contents::Values))?;
                }
                Token::CurlyBracketBlock if rules => {
                    let kind = if matches!(statement, Statement::FontFacePrelude) {
                        ResourceKind::Font
                    } else {
                        contents.kind()
                    };
                    self.walk_nested(parser, Some(Contents::Rules(kind)))?;
                    statement = Statement::Start;
                    continue;
                }
                Token::CurlyBracketBlock => {
                    self.walk_nested(parser, kind.map(Contents::Values))?;
                }
                _ => {}
            }
            statement = match statement {
                Statement::Start => Statement::Body,
                Statement::ImportSource => Statement::OtherPrelude,
                statement => statement,
            };
        }
    }

    fn walk_nested(
        &mut self,
        parser: &mut Parser<'_>,
        contents: Option<Contents>,
    ) -> Result<(), ParseError<()>> {
        parser.parse_nested_block(|nested| {
            if let Some(contents) = contents {
                return self.walk(nested, contents);
            }
            // At-rule conditions use URL tokens as syntax without fetching those URLs.
            while nested.next_including_whitespace_and_comments().is_ok() {}
            Ok(())
        })
    }

    fn replace(&mut self, range: Range<usize>, kind: ResourceKind, url: &str, wrap_in_url: bool) {
        let resolved = (self.resolve)(kind, url);
        let replacement = resolved.as_deref().unwrap_or("data:,");
        self.output.push_str(&self.input[self.copied..range.start]);
        if wrap_in_url {
            self.output.push_str("url(");
        }
        serialize_string(replacement, &mut self.output)
            .expect("serializing a CSS string into a String cannot fail");
        if wrap_in_url {
            self.output.push(')');
        }
        self.copied = range.end;
    }
}

/// Prevents both copied text and rewritten URLs from ending an HTML style element.
fn escape_style_end_tags(css: String) -> String {
    let mut output = String::new();
    let mut copied = 0;
    for (start, _) in css.match_indices("</") {
        if css.as_bytes()[start..]
            .get(..7)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case(b"</style"))
        {
            output.push_str(&css[copied..start + 1]);
            output.push_str("\\2f ");
            copied = start + 2;
        }
    }
    if copied == 0 {
        return css;
    }
    output.push_str(&css[copied..]);
    output
}
