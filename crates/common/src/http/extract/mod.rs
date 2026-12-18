use std::{
    future,
    time::Instant,
};

use axum::{
    extract::{
        FromRef,
        FromRequest,
        FromRequestParts,
        OptionalFromRequest,
        Request,
    },
    http::request::Parts,
    response::{
        IntoResponse,
        Response,
    },
};
use bytes::Bytes;
use errors::ErrorMetadata;
use fastrace::Span;
use futures::TryFutureExt as _;
use http::HeaderMap;
use serde::{
    de::DeserializeOwned,
    Serialize,
};

use self::unknown_fields::{
    ArgumentSource,
    ArgumentsOrigin,
    ReportUnknownFields,
};
use crate::http::HttpResponseError;

mod unknown_fields;

pub struct RequestInitTime(pub Instant);

impl<S> FromRequestParts<S> for RequestInitTime
where
    S: Send + Sync,
{
    type Rejection = HttpResponseError;

    async fn from_request_parts(_: &mut Parts, _: &S) -> Result<Self, Self::Rejection> {
        Ok(Self(Instant::now()))
    }
}

pub struct Path<T>(pub T);

/// Wrapper type around axum::extract::Path that uses HttpResponseError instead
/// of PathRejection to make sure we get propper logging / error reporting.
impl<S, T> FromRequestParts<S> for Path<T>
where
    T: DeserializeOwned + Send,
    S: Send + Sync,
{
    type Rejection = HttpResponseError;

    async fn from_request_parts(req: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        #[allow(clippy::disallowed_types)]
        let t = axum::extract::Path::<T>::from_request_parts(req, state)
            .await
            .map_err(|e| {
                anyhow::anyhow!(ErrorMetadata::bad_request("BadPathArgs", e.to_string()))
            })?;
        Ok(Self(t.0))
    }
}

pub struct Query<T>(pub T);

/// Wrapper type around axum::extract::Query that uses HttpResponseError instead
/// of PathRejection to make sure we get propper logging / error reporting.
/// Unknown parameters are counted and reported like unknown JSON body fields,
/// see `unknown_fields`.
impl<S, T> FromRequestParts<S> for Query<T>
where
    T: DeserializeOwned + Send,
    S: Send + Sync,
{
    type Rejection = HttpResponseError;

    async fn from_request_parts(req: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        #[allow(clippy::disallowed_types)]
        let ReportUnknownFields {
            value,
            unknown_fields,
        } = axum::extract::Query::<ReportUnknownFields<T>>::from_request_parts(req, state)
            .await
            .map_err(|e| {
                anyhow::anyhow!(ErrorMetadata::bad_request("BadQueryArgs", e.to_string()))
            })?
            .0;
        unknown_fields.report(
            ArgumentSource::Query,
            &ArgumentsOrigin::new(&req.method, &req.extensions, &req.headers),
        );
        Ok(Self(value))
    }
}

pub struct Json<T>(pub T);

async fn buffer_body<S: Send + Sync>(req: Request, state: &S) -> anyhow::Result<Bytes> {
    let span = Span::enter_with_local_parent("buffering_body");
    let bytes = Bytes::from_request(req, state)
        .await
        .map_err(|e| anyhow::anyhow!(ErrorMetadata::bad_request("BadJsonBody", e.body_text())))?;
    if let Some(duration) = span.elapsed() {
        span.add_property(|| ("num_bytes", bytes.len().to_string()));
        span.add_property(|| {
            (
                "megabytes_per_sec",
                format!("{:.3}", bytes.len() as f64 / (duration.as_secs_f64() * 1e6)),
            )
        });
    }
    Ok(bytes)
}

/// Fork of axum::Json that uses HttpResponseError instead of JsonRejection to
/// make sure we get propper logging / error reporting and integrates with our
/// tracing framework. Unknown fields in the body are counted and reported, see
/// `unknown_fields`. Note that we also implement OptionalFromRequest below!
impl<S, T> FromRequest<S> for Json<T>
where
    T: DeserializeOwned,
    S: Send + Sync,
{
    type Rejection = HttpResponseError;

    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        if !json_content_type(req.headers()) {
            let err = anyhow::anyhow!(ErrorMetadata::bad_request(
                "BadJsonBody",
                "Expected request with `Content-Type: application/json`",
            ));
            return Err(err.into());
        }
        let origin = ArgumentsOrigin::new(req.method(), req.extensions(), req.headers());
        let bytes = buffer_body(req, state).await?;
        Ok(Self(parse_json_body(&bytes, &origin)?))
    }
}

impl<S, T> OptionalFromRequest<S> for Json<T>
where
    T: DeserializeOwned,
    S: Send + Sync,
{
    type Rejection = HttpResponseError;

    async fn from_request(req: Request, state: &S) -> Result<Option<Self>, Self::Rejection> {
        if !json_content_type(req.headers()) {
            return Ok(None);
        }
        let origin = ArgumentsOrigin::new(req.method(), req.extensions(), req.headers());
        let bytes = buffer_body(req, state).await?;
        Ok(Some(Self(parse_json_body(&bytes, &origin)?)))
    }
}

fn parse_json_body<T: DeserializeOwned>(
    bytes: &[u8],
    origin: &ArgumentsOrigin,
) -> anyhow::Result<T> {
    let _span = Span::enter_with_local_parent("parse_json");
    #[allow(clippy::disallowed_types)]
    let ReportUnknownFields {
        value,
        unknown_fields,
    } = axum::Json::<ReportUnknownFields<T>>::from_bytes(bytes)
        .map_err(|e| anyhow::anyhow!(ErrorMetadata::bad_request("BadJsonBody", e.body_text())))?
        .0;
    unknown_fields.report(ArgumentSource::Body, origin);
    Ok(value)
}

pub fn json_content_type(headers: &HeaderMap) -> bool {
    let Some(content_type) = headers.get(http::header::CONTENT_TYPE) else {
        return false;
    };
    let Ok(content_type) = content_type.to_str() else {
        return false;
    };
    let Ok(mime) = content_type.parse::<::mime::Mime>() else {
        return false;
    };
    mime.type_() == "application"
        && (mime.subtype() == "json" || mime.suffix().is_some_and(|name| name == "json"))
}

impl<T> IntoResponse for Json<T>
where
    T: Serialize,
{
    #[fastrace::trace]
    fn into_response(self) -> Response {
        axum::Json(self.0).into_response()
    }
}

/// Like `axum::extract::State`, but customizable
pub struct MtState<T>(pub T);

impl<S, T> FromRequestParts<S> for MtState<T>
where
    T: FromMtState<S>,
    S: Send + Sync,
{
    type Rejection = HttpResponseError;

    fn from_request_parts(
        parts: &mut Parts,
        state: &S,
    ) -> impl Future<Output = Result<Self, Self::Rejection>> + Send {
        T::from_request_parts(parts, state).map_ok(MtState)
    }
}

pub trait FromMtState<Outer>: Sized {
    fn from_request_parts(
        parts: &mut Parts,
        state: &Outer,
    ) -> impl Future<Output = Result<Self, HttpResponseError>> + Send;
}

impl<Outer, T: FromRef<Outer>> FromMtState<Outer> for T
where
    T: Send + Sync,
{
    fn from_request_parts(
        _parts: &mut Parts,
        state: &Outer,
    ) -> impl Future<Output = Result<Self, HttpResponseError>> + Send {
        future::ready(Ok(T::from_ref(state)))
    }
}
