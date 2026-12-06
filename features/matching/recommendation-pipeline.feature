Feature: Recommendations follow owned opportunity and criteria versions

  @BR-MAT-001 @BR-MAT-002 @BR-MAT-003 @BR-MAT-004 @BR-MAT-005 @BR-MAT-006 @BR-MAT-008 @BR-MAT-009 @BR-JOB-004 @BR-JOB-005 @BR-JOB-007
  Scenario: Individual decisions and retry-safe notification intent
    Given two owned searches and an immutable synthetic opportunity available to both
    When the same opportunity version is projected for both accounts and redelivered
    Then extraction is shared and each account gets its own score and listing decision
    And a qualifying account receives a single recommendation-created event
    When a relevant profile revision, a contact change and an ignore transition arrive
    Then the listing changes only for relevant inputs and an ignored job is no longer actionable
    And historical evidence, uncertainty and the score limitation are available only to the owner

  @BR-MAT-007 @BR-MAT-004
  Scenario: Correct evidence without rewriting an evaluation
    Given an owned result and its verified source
    When the owner corrects a requirement and a link-only result is discovered
    Then the correction adds a new evaluation and keeps the earlier one readable
    And the link-only result retains unknown requirements without a score

  @BR-MAT-011
  Scenario: Role hints influence order among equally suitable offers
    Given a profile qualifies for two offers with different titles
    When only one title matches an optional role hint
    Then both offers can produce recommendations with the same compatibility score
    And the offer with the matching role hint is listed first
    And an explicitly excluded title retains its exclusion

  @BR-MAT-012
  Scenario: Match a cadence against explicitly comparable offer evidence
    Given a search requiring a minimum of two remote days per week
    Then a known weekly shortfall prevents eligibility
    And a missing or differently expressed cadence stays visible as unknown
    And changing the same cadence to preferred preserves eligibility and prioritizes matches at equal scores

  @BR-MAT-013
  Scenario: Explain direction alignment separately from matching evidence
    Given two offers qualify with the same verified compatibility
    When the title of only one offer supports an approved role family
    Then both remain eligible with the same score
    And the other offer shows unknown direction alignment
