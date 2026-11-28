Feature: Register an owned application draft

  @BR-APP-002
  Scenario: Create a draft from an owned offer version
    Given an accessible immutable offer version
    When the owner creates an application draft
    Then the record starts in draft and identifies the exact offer version
    And the create request cannot set the application status

  @BR-APP-001
  Scenario: Detect a second application across versions of the same offer
    Given the owner has an active draft for an opportunity
    When the owner uses a different version from the same opportunity
    Then a second draft requires explicit confirmation

  @BR-APP-001 @BR-APP-002
  Scenario: Retry the same draft creation
    Given a successful creation request with an idempotency key
    When the owner retries the same effective request
    Then the same draft and location are returned
    And the key cannot be reused for another effective request

  @BR-ACC-002
  Scenario: Conceal drafts and opportunity versions owned by someone else
    Given an existing application and an inaccessible opportunity version
    Then another account or tenant cannot read the existing application
    And creating from an inaccessible offer returns the same denial as an absent offer
