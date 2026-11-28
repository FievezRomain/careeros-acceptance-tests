Feature: Deliver the exact approved message into the owner's CareerOS inbox

  @BR-COM-001 @BR-COM-002
  Scenario: Require approval and confirmation for the current message
    Given a person owns a message draft
    Then a missing approval, changed digest or missing confirmation cannot deliver it
    And a newer draft version requires its own approval

  @BR-COM-003 @BR-ACC-002
  Scenario: Materialize only one owned inbox message
    Given the current draft is approved
    When the owner confirms delivery and retries the request
    Then the original receipt and exact inbox message are returned
    And a different key cannot deliver the same approved version again
    And another account or tenant cannot read the message

  @BR-COM-004
  Scenario: Report failure without creating an inbox message
    Given an approved draft has an unavailable channel or recipient
    When the owner confirms delivery
    Then its receipt reports the reason and whether retry is safe
