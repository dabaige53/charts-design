use std::str::FromStr;

use chrono::DateTime;
use chrono_tz::Tz;
use croner::Cron;
use serde::{Deserialize, Serialize};

use super::error::{require, Error, Result};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CronSpec {
    pub expression: String,
    pub time_zone: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(
    tag = "mode",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum Schedule {
    Interval {
        enabled: bool,
        interval_seconds: u64,
    },
    Cron {
        enabled: bool,
        expression: String,
        time_zone: String,
    },
}

impl Schedule {
    pub(super) fn interval(interval_seconds: u64) -> Self {
        Self::Interval {
            enabled: true,
            interval_seconds,
        }
    }

    pub(super) fn cron(spec: &CronSpec) -> Self {
        Self::Cron {
            enabled: true,
            expression: spec.expression.clone(),
            time_zone: spec.time_zone.clone(),
        }
    }

    pub(super) fn with_enabled(mut self, value: bool) -> Self {
        match &mut self {
            Self::Interval { enabled, .. } | Self::Cron { enabled, .. } => *enabled = value,
        }
        self
    }

    pub(super) fn interval_seconds(&self) -> u64 {
        match self {
            Self::Interval {
                enabled: true,
                interval_seconds,
            } => *interval_seconds,
            _ => 0,
        }
    }

    pub(super) fn next_due(&self, after: i64) -> Result<Option<i64>> {
        let (enabled, next) = match self {
            Self::Interval {
                enabled,
                interval_seconds,
            } => {
                let next = i64::try_from(*interval_seconds)
                    .ok()
                    .filter(|seconds| *seconds > 0)
                    .and_then(|seconds| after.checked_add(seconds))
                    .ok_or_else(|| invalid("采集间隔必须为正整数秒"))?;
                (*enabled, next)
            }
            Self::Cron {
                enabled,
                expression,
                time_zone,
            } => {
                require(
                    expression.len() <= 120 && expression.split_ascii_whitespace().count() == 5,
                    "Cron 表达式须包含五个字段",
                    "INVALID_SCHEDULE",
                )?;
                let cron = Cron::from_str(expression).map_err(|_| invalid("Cron 表达式无效"))?;
                let zone: Tz = time_zone.parse().map_err(|_| invalid("采集时区无效"))?;
                let start = DateTime::from_timestamp(after, 0)
                    .ok_or_else(|| invalid("采集时间无效"))?
                    .with_timezone(&zone);
                let next = cron
                    .find_next_occurrence(&start, false)
                    .map_err(|_| invalid("Cron 表达式没有可用的下次运行时间"))?;
                (*enabled, next.timestamp())
            }
        };
        Ok(enabled.then_some(next))
    }
}

pub(super) fn next_run_at(due: Option<i64>) -> Option<String> {
    due.and_then(|time| DateTime::from_timestamp(time, 0))
        .map(|time| time.to_rfc3339())
}

fn invalid(message: &str) -> Error {
    Error::new("INVALID_SCHEDULE", message)
}
