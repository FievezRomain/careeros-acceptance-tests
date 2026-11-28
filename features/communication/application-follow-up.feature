Feature: Follow up on an owned application
  # Executed by npm run test:application-follow-up through the imported n8n webhook.
  @BR-COM-005 @BR-ACC-002
  Scenario: The latest owned activity and the chosen delay determine the due date
    Given an owned application with several recorded activities
    When the follow-up workflow checks the application
    Then it uses the latest activity and the person's selected delay
    And it refuses a request from outside the owner or trusted workflow boundary

  @BR-COM-005 @BR-COM-006
  Scenario: A terminal state cancels preparation and stops a pending delivery
    Given an owned application has become terminal
    When the workflow checks for a follow-up or confirms a prepared draft
    Then it returns a cancellation without delivering any message

  @BR-COM-001 @BR-COM-002 @BR-COM-006
  Scenario: The same activity prepares one draft with an explicit delivery gate
    Given an owned application has a due follow-up
    When preparing the follow-up more than once
    Then the workflow returns the same draft without delivering it
    And delivery requires the reviewed preview, an approval and explicit confirmation

  @BR-COM-003 @BR-COM-004
  Scenario: A transient failure retries the same request with bounded attempts
    Given confirmed delivery has a transient service failure
    When the workflow retries
    Then it reuses the same idempotency key and preserves the delivery receipt
    And it distinguishes retry exhaustion from a recorded failed delivery
