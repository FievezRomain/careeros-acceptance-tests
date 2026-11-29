Feature: Ingest minimized lifecycle observations for one account
  # Executed against the Analytics HTTP boundary by npm run test:analytics-ingestion.
  @BR-ACC-002 @BR-ANA-006
  Scenario: Only the owning relay can deliver minimized observations
    Given Matching and Application provide versioned lifecycle facts
    When an authorized relay delivers observations to Analytics
    Then supported facts are acknowledged without exposing their content
    And a mismatched account, tenant or source permission is denied
    And private application text is rejected

  @BR-ANA-008
  Scenario: Replaying and correcting an observation preserves one immutable record per fact
    Given an application correction arrives before the original status observation
    When each fact is recorded, replayed and delivered again after service restart
    Then each fact retains its original identity and sequence
    And requests that reuse an identity or sequence with conflicting facts are rejected
