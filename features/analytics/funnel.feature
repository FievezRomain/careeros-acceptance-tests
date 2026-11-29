Feature: Report an owned funnel over a UTC period
  # Executed against the Analytics HTTP boundary by npm run test:analytics-funnel.
  @BR-ACC-002 @BR-ANA-001 @BR-ANA-002 @BR-ANA-003 @BR-ANA-004 @BR-ANA-006 @BR-ANA-007
  Scenario: The owner's historical funnel counts first milestones and conversion cohorts
    Given multiple accounts across tenants have observed recommendations and application milestones
    When the signed-in owner reads a funnel for a UTC date range
    Then the report counts the owner's first occurrence of each milestone
    And the report distinguishes unavailable counts from observed zeroes
    And each conversion states its numerator and denominator for the same cohort and period
    And the response explains its observed scope without exposing underlying content or identifiers

  @BR-ANA-002 @BR-ANA-004 @BR-ANA-005
  Scenario: Late corrections recalculate a milestone at its original time
    Given a correction arrives before the affected status observation
    When the original history arrives and the owner reads the original period
    Then the corrected status determines its milestone without double counting the original
    And the earlier facts remain available to replay
